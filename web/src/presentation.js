export const nextTwenty = (rows, t) => rows.filter((m) => m.rd > t && m.rd <= t + 1200);
export const alreadyLost = (rows, t) => rows.filter((m) => m.rd <= t && m.ra > t);
export const closeCall = (m) => Math.abs(m.rd - m.ra - m.walk) < 60;
export const CLOSE_CALL = 'Close call: on the recorded weekday about half of the warnings this close came true.';
// minutes between the two clock times on screen (the missed departure and the next one), so the sum is checkable
export const waitMin = (m) => (m.next ? Math.floor(m.next.dep / 60) - Math.floor(m.rd / 60) : null);
export const timeBasis = (predicted) => predicted === false ? 'timetable, no prediction yet' : 'predicted';
export function headlineCounts(upcoming, t) {
  const soon = nextTwenty(upcoming, t);
  return { count: soon.length, costly: soon.filter((m) => m.next && waitMin(m) >= 10).length };
}
// The timeline's bars: the headline's at-risk count at the start of every `step` seconds, from the forecast in force
// then. A forecast Relate has not run yet is pending (drawn as a stub, never as zero); on the timetable nothing misses.
export function riskSeries(snapshots, forecasts, t0, t1, step = 120, timetable = false) {
  const bars = [];
  for (let t = t0; t < t1; t += step) {
    let k = 0;
    snapshots.forEach((s, i) => { if (s.ts <= t) k = i; });
    if (timetable) bars.push({ t, count: 0, costly: 0 });
    else if (!forecasts[k]) bars.push({ t, pending: true });
    else bars.push({ t, ...headlineCounts(forecasts[k].filter((m) => m.rd > t), t) });
  }
  return bars;
}
export function costliest(rows, t) {
  return nextTwenty(rows, t).filter((m) => m.next)
    .sort((a, b) => waitMin(b) - waitMin(a))[0];
}
export function warningHistory(snapshots, forecasts, t) {
  const pairs = new Map();
  snapshots.forEach((snap, j) => {
    if (snap.ts > t || !forecasts[j]) return;
    const end = snapshots[j + 1]?.ts ?? Infinity;
    for (const m of forecasts[j]) if (m.ra >= snap.ts && m.ra < end && m.ra <= t) {
      pairs.set(`${m.ta}|${m.tb}`, m.resolveAt && t < m.resolveAt ? { ...m, outcome: 'pending' } : m);
    }
  });
  return [...pairs.values()].sort((a, b) => a.ra - b.ra);
}
export function liveService(payload, t) {
  const times = Object.values(payload.snapshots[0].live).flatMap((events) => events.flatMap(([, a, d]) => [a, d]))
    .filter((v) => v != null && v > t);
  return { noTrains: !times.some((v) => v <= t + 3600), next: times.length ? Math.min(...times) : null };
}
export function outcomeCounts(rows) {
  return Object.fromEntries(['came true', 'false alarm', 'disputed', 'pending', 'unknown'].map((outcome) =>
    [outcome, rows.filter((m) => m.outcome === outcome).length]));
}

export function outcomeSummary(rows) {
  const c = outcomeCounts(rows);
  return `${c['came true']} came true, ${c['false alarm']} false alarms, ${c.disputed} disputed, ${c.pending} pending`
    + (c.unknown ? `, ${c.unknown} unknown` : '');
}

// The payload and snapshots are immutable. Build the planned-time lookup once per
// snapshot, then only apply the moving clock window during playback.
const delayEvents = new WeakMap();
function delays(payload, snapshot) {
  let cached = delayEvents.get(payload);
  if (!cached) delayEvents.set(payload, cached = new Map());
  if (!cached.has(snapshot)) {
    const events = [];
    for (const trip of payload.trips) {
      const planned = new Map(trip.events.map(([s, seq, a, d]) => [s, [a, d]]));
      for (const [s, a, d] of payload.snapshots[snapshot]?.live[trip.id] ?? []) {
        const times = planned.get(s);
        if (!times) continue;
        for (const [i, predicted] of [a, d].entries()) {
          if (predicted == null || times[i] == null) continue;
          const delay = predicted - trip.mid - times[i];
          if (delay > 0) events.push({ line: trip.line, predicted, delay });
        }
      }
    }
    cached.set(snapshot, events);
  }
  return cached.get(snapshot);
}

// All underlying predicted stop events, including trains excluded from warnings.
export function runningLate(payload, snapshot, t) {
  const late = new Map();
  for (const { line, predicted, delay } of delays(payload, snapshot)) {
    if (predicted >= t - 120 && predicted <= t + 3600) late.set(line, Math.max(late.get(line) ?? 0, delay));
  }
  return late;
}
