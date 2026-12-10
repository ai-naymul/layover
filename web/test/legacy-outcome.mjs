// what really happened, from the recording: the every-route rule on observed times when we have them, else on
// each stop's last predicted time. The route shown is the one that decided it (the best one), and the outcome is
// only known once both trains have run.
export function legacyOutcome(data, m) {
  const truth = (tk) => data.truth[tk];
  let observed = true, unknown = false, best = null, evidenceAt = 0;
  for (const x of data.transfers) {
    const A = truth(`${m.ta}|${x.a}`), B = truth(`${m.tb}|${x.b}`);
    if (!A || !B) continue;
    const useObs = A[2] != null && B[3] != null;
    if (!useObs) observed = false;
    const arr = useObs ? A[2] : A[0], dep = useObs ? B[3] : B[1];
    if (arr == null || dep == null) { unknown = true; continue; }
    evidenceAt = Math.max(evidenceAt, arr, dep);
    const margin = dep - (arr + x.min_time);
    if (!best || margin > best.margin) best = { a: arr, d: dep, walk: x.min_time, margin, at: stationName(data, x.a), dest: stationName(data, x.b) };
  }
  const made = best && best.margin >= 0;
  return { ...m, final: best, resolveAt: best ? made ? Math.max(best.a, best.d) : evidenceAt : null,
    outcome: made ? 'false alarm' : unknown || !best ? 'unknown' : 'came true',
    truthSource: observed && data.meta.observed_truth ? 'observed from vehicle positions' : "the feed's final prediction for both trains" };
}

const names = new WeakMap();
function stationName(data, stop) {
  if (!names.has(data)) names.set(data, {
    stationById: new Map(data.stations.map((st) => [st.id, st.name])),
    stationOfStop: new Map(data.stops.map((sp) => [sp.id, sp.station])),
  });
  const { stationById, stationOfStop } = names.get(data);
  return stationById.get(stationOfStop.get(stop)) ?? stop;
}

