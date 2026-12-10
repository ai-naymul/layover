export const nextTwenty = (rows, t) => rows.filter((m) => m.rd > t && m.rd <= t + 1200);
export const alreadyLost = (rows, t) => rows.filter((m) => m.rd <= t && m.ra > t);
export const closeCall = (m) => Math.abs(m.rd - m.ra - m.walk) < 60;
export const CLOSE_CALL = 'close call: in the test about 6 in 10 such warnings came true';
export const timeBasis = (predicted) => predicted === false ? 'timetable, no prediction yet' : 'predicted';
export function headlineCounts(upcoming, t) {
  const soon = nextTwenty(upcoming, t);
  return { count: soon.length, costly: soon.filter((m) => m.next && m.next.dep - m.rd >= 600).length };
}
export function costliest(rows, t) {
  return nextTwenty(rows, t).filter((m) => m.next)
    .sort((a, b) => (b.next.dep - b.rd) - (a.next.dep - a.rd))[0];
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
