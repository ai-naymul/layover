import { nextTwenty } from './presentation.js';
export const decisionKey = (m) => JSON.stringify([m.liveAt ?? m.snap, m.tb, m.dest, m.seq_b]);
export function decisionGroups(rows, t, line = '') {
  const groups = new Map();
  for (const m of nextTwenty(rows, t)) {
    const id = `${m.tb}|${m.dest}`;
    if (!groups.has(id)) groups.set(id, { id, deadline: m.rd, warning: m, warnings: [] });
    const g = groups.get(id);
    g.warnings.push(m);
    if (m.rd < g.deadline || (m.rd === g.deadline && m.seq_b < g.warning.seq_b)) {
      g.deadline = m.rd; g.warning = m;
    }
  }
  return [...groups.values()].filter((g) => !line || g.warnings.some((m) => m.feeder === line || m.connect === line))
    .sort((a, b) => a.deadline - b.deadline || a.id.localeCompare(b.id));
}
