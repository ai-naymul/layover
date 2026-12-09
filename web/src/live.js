// Retain the graph result across mode switches; polling remains rate limited.
export const createLiveCache = () => ({
  result: null, lastFetch: 0,
  refreshDelay(now = Date.now()) { return Math.max(0, 30000 - (now - this.lastFetch)); },
  showCached(show) { if (this.result) show(this.result); },
});

// MBTA JSON:API to the same payload the recorded engine consumes. No browser globals in the transform.
const TZ = 'America/New_York';
const seconds = (s) => { const n = s == null ? NaN : Date.parse(s) / 1000; return Number.isFinite(n) ? n : null; };
const rel = (r, name) => r?.relationships?.[name]?.data?.id;
const parts = (ts) => Object.fromEntries(new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
}).formatToParts(new Date(ts * 1000)).map((p) => [p.type, p.value]));

// MBTA's service day continues after midnight until 3 AM. Resolve midnight's own offset with Intl,
// including on daylight saving transition days, rather than subtracting the current wall clock time.
export function bostonMidnight(ts) {
  const p = parts(ts);
  const day = Date.UTC(+p.year, +p.month - 1, +p.day - (+p.hour < 3 ? 1 : 0)) / 1000;
  let mid = day;
  for (let i = 0; i < 3; i++) {
    const x = parts(mid);
    const wall = Date.UTC(+x.year, +x.month - 1, +x.day, +x.hour, +x.minute, +x.second) / 1000;
    mid += day - wall;
  }
  return mid;
}

export function buildLivePayload(demo, predictionsJson, alertsJson, nowSeconds) {
  const included = new Map((predictionsJson.included ?? []).map((r) => [`${r.type}|${r.id}`, r]));
  for (const r of alertsJson.included ?? []) included.set(`${r.type}|${r.id}`, r);
  const stops = new Map(demo.stops.map((s) => [s.id, { ...s, lines: [...s.lines] }]));
  const stationNodes = new Map(demo.stations.map((s) => [s.id, s]));
  const stations = new Set(stationNodes.keys());
  const originalStops = new Set(stops.keys());
  const at = new Map();
  for (const s of stops.values()) {
    if (!at.has(s.station)) at.set(s.station, []);
    at.get(s.station).push(s);
  }
  const mapStops = (id, line, all = false) => {
    if (stops.has(id)) {
      if (line && !stops.get(id).lines.includes(line)) stops.get(id).lines.push(line);
      return [id];
    }
    const source = included.get(`stop|${id}`);
    const parent = stations.has(id) ? id : rel(source, 'parent_station');
    const candidates = (at.get(parent) ?? []).filter((s) => !line || s.lines.includes(line));
    if (candidates.length) return (all ? candidates : candidates.slice(0, 1)).map((s) => s.id);
    // Some feed stop ids have changed parent ids. Match the named station and line,
    // never a nearby station, before introducing a real stop outside the map.
    const a = source?.attributes;
    const aliases = demo.stops.filter((s) => s.name === a?.name && (!line || s.lines.includes(line)));
    if (aliases.length) return (all ? aliases : aliases.slice(0, 1)).map((s) => s.id);
    if (!a?.name || a.latitude == null || a.longitude == null) return [];
    const station = parent ?? id;
    if (!stationNodes.has(station)) {
      const pa = included.get(`stop|${station}`)?.attributes ?? a;
      stationNodes.set(station, { id: station, name: pa.name, lat: pa.latitude ?? a.latitude,
        lon: pa.longitude ?? a.longitude, lines: line ? [line] : [] });
      stations.add(station);
    }
    const stop = { id, name: a.name, lat: a.latitude, lon: a.longitude, station, lines: line ? [line] : [] };
    stops.set(id, stop);
    if (!at.has(station)) at.set(station, []);
    at.get(station).push(stop);
    return [id];
  };
  const stats = { predictions: predictionsJson.data.length, mappedStops: 0, droppedStops: 0, addedStops: 0, outsideStops: {}, events: 0 };
  const grouped = new Map();
  for (const p of predictionsJson.data) {
    const tid = rel(p, 'trip'), trip = included.get(`trip|${tid}`);
    const line = rel(trip, 'route') ?? rel(p, 'route');
    if (!tid || !demo.lines[line]) continue;
    const raw = rel(p, 'stop'), stop = mapStops(raw, line)[0];
    if (!originalStops.has(raw)) {
      const k = `${line} ${raw}`;
      stats.outsideStops[k] = (stats.outsideStops[k] ?? 0) + 1;
    }
    if (!stop) { stats.droppedStops++; continue; }
    const a = p.attributes ?? {};
    const ra = seconds(a.arrival_time), rd = seconds(a.departure_time);
    if (ra == null && rd == null) continue;
    if (!originalStops.has(stop)) stats.addedStops++;
    if (stop !== raw) stats.mappedStops++;
    const schedule = included.get(`schedule|${rel(p, 'schedule')}`)?.attributes;
    const sa = seconds(schedule?.arrival_time), sd = seconds(schedule?.departure_time);
    if (!grouped.has(tid)) grouped.set(tid, { id: tid, line, direction: trip?.attributes?.direction_id ?? a.direction_id,
      headsign: trip?.attributes?.headsign ?? a.trip_headsign ?? line, records: [] });
    grouped.get(tid).records.push({ stop, seq: a.stop_sequence, sa, sd, ra, rd });
  }
  const live = {}, trips = [];
  for (const t of grouped.values()) {
    const records = [...new Map(t.records.sort((a, b) => a.seq - b.seq).map((r) => [`${r.stop}|${r.seq}`, r])).values()];
    const scheduled = records.flatMap((r) => [r.sa, r.sd]).filter((n) => n != null);
    const added = !scheduled.length;
    const mid = bostonMidnight(scheduled.length ? Math.min(...scheduled) : nowSeconds);
    const { records: _, ...trip } = t;
    trips.push({ ...trip, added, mid, events: records.map((r) => [r.stop, r.seq, r.sa == null ? null : r.sa - mid, r.sd == null ? null : r.sd - mid]) });
    live[t.id] = records.map((r) => [r.stop, r.ra, r.rd]);
    stats.events += records.length;
  }
  const alerts = [];
  for (const a of alertsJson.data) {
    const attrs = a.attributes ?? {};
    const periods = (attrs.active_period ?? []).filter((p) => (seconds(p.start) ?? 0) <= nowSeconds && (seconds(p.end) ?? Infinity) >= nowSeconds);
    if (!periods.length) continue;
    const affectedStops = new Set(), lines = new Set();
    for (const e of attrs.informed_entity ?? []) {
      if (demo.lines[e.route]) lines.add(e.route);
      if (e.stop) for (const id of mapStops(e.stop, e.route, true)) affectedStops.add(id);
      if (!e.route && !e.stop && e.route_type != null) {
        for (const [id, l] of Object.entries(demo.lines)) {
          if ((e.route_type === 2 && l.mode === 'commuter_rail') || (e.route_type === 0 && id.startsWith('Green'))
            || (e.route_type === 1 && l.mode === 'subway' && !id.startsWith('Green'))) lines.add(id);
        }
      }
    }
    // Only the current contiguous period is needed by the time-filtered search, not a span across inactive gaps.
    const period = periods[0];
    alerts.push({ id: a.id, header: String(attrs.header ?? '').replace(/[\u2013\u2014]/g, ','), effect: attrs.effect ?? null, cause: attrs.cause ?? null,
      active_from: seconds(period.start) ?? 0, active_to: seconds(period.end) ?? 253402300799,
      stops: [...affectedStops], lines: [...lines] });
  }
  return { lines: demo.lines, stations: [...stationNodes.values()], stops: [...stops.values()], transfers: demo.transfers,
    trips, alerts, snapshots: [{ ts: nowSeconds, live }], stats };
}

export async function fetchLive(demo, { signal, fetcher = fetch, now = () => Date.now() / 1000 } = {}) {
  const base = 'https://api-v3.mbta.com';
  const predictions = new URL(`${base}/predictions`);
  predictions.searchParams.set('filter[route]', Object.keys(demo.lines).join(','));
  predictions.searchParams.set('include', 'trip,schedule,stop,stop.parent_station');
  const alerts = `${base}/alerts?filter[route_type]=0,1,2&filter[datetime]=NOW`;
  const get = async (url) => {
    const r = await fetcher(url, { signal });
    if (!r.ok) throw new Error(r.status === 429 ? 'The MBTA request limit was reached. Wait a minute before trying Live now again.' : `The MBTA API returned HTTP ${r.status}.`);
    const json = await r.json();
    if (!Array.isArray(json.data)) throw new Error('The MBTA API returned an unreadable response.');
    if (json.links?.next) throw new Error('The MBTA API returned only part of the predictions. Try Live now again later.');
    return json;
  };
  const [p, a] = await Promise.all([get(predictions), get(alerts)]);
  return buildLivePayload(demo, p, a, Math.floor(now()));
}
