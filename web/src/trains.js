// Where is each train at time t? Built from the same stop events the cascade runs on.
// Timetable times come from GTFS (seconds after service midnight); live times are the feed's
// predictions. Stops the feed did not predict carry the nearest known delay forward.

export function buildTrips(data, mid, stationOfStop) {
  const byTrip = new Map();
  for (const r of data.trips) {
    if (!byTrip.has(r.trip)) byTrip.set(r.trip, []);
    byTrip.get(r.trip).push(r);
  }
  const trips = [];
  for (const [id, rows] of byTrip) {
    rows.sort((a, b) => a.seq - b.seq);
    const ev = [];
    for (const r of rows) {
      const station = stationOfStop(r.stop);
      if (!station || (r.sa == null && r.sd == null)) continue;
      const schA = mid + (r.sa ?? r.sd), schD = mid + (r.sd ?? r.sa);
      const prev = ev.at(-1);
      if (prev && prev.station === station) continue;   // two platforms, one station dot
      ev.push({ station, schA, schD, ra: r.ra, rd: r.rd });
    }
    if (ev.length < 2) continue;
    const known = ev.map((e) => (e.ra != null ? e.ra - e.schA : e.rd != null ? e.rd - e.schD : null));
    let carry = known.find((v) => v != null) ?? 0;
    for (let i = 0; i < ev.length; i++) {
      if (known[i] != null) carry = known[i];
      const e = ev[i];
      e.delay = carry;
      e.liveA = e.ra ?? e.schA + carry;
      e.liveD = Math.max(e.liveA, e.rd ?? e.schD + carry);
      if (i && e.liveA < ev[i - 1].liveD) { e.liveA = ev[i - 1].liveD; e.liveD = Math.max(e.liveD, e.liveA); }
    }
    trips.push({ id, route: rows[0].route, ev, live: known.some((v) => v != null) });
  }
  return trips;
}

// Returns null when the train is not in service at t, else the segment it is on.
export function trainAt(trip, t, live) {
  const ev = trip.ev;
  const A = (e) => (live ? e.liveA : e.schA);
  const D = (e) => (live ? e.liveD : e.schD);
  const first = ev[0], last = ev.at(-1);
  if (t < A(first) - 40 || t > D(last) + 40) return null;
  const fade = Math.min(1, (t - (A(first) - 40)) / 40, (D(last) + 40 - t) / 40);
  if (t <= A(first)) return { from: first, to: first, p: 0, next: first, fade };
  let lo = 0, hi = ev.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (A(ev[m]) <= t) lo = m; else hi = m - 1;
  }
  const e = ev[lo];
  if (t <= D(e) || lo === ev.length - 1) return { from: e, to: e, p: 0, next: ev[lo + 1] ?? e, fade, dwell: true };
  const n = ev[lo + 1];
  const p = Math.min(1, (t - D(e)) / Math.max(1, A(n) - D(e)));
  return { from: e, to: n, p: p * p * (3 - 2 * p), next: n, fade };   // ease out of and into stations
}
