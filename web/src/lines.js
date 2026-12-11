// Line names and colours, shared by the map, the board and the matched-graph diagram. No DOM here.
// Muted MBTA hues: the lines read as the MBTA's without shouting over the warnings, which own the strong colours.
const G = { color: '#5E9479', family: 'Green', pill: '#5E9479', ink: '#fff' };
export const LINES = {
  Red: { name: 'Red Line', short: 'Red', color: '#B4676D', family: 'Red', pill: '#B4676D', ink: '#fff' },
  Mattapan: { name: 'Mattapan Line', short: 'Mattapan', color: '#B4676D', family: 'Mattapan', pill: '#B4676D', ink: '#fff' },
  Orange: { name: 'Orange Line', short: 'Orange', color: '#BD8E5F', family: 'Orange', pill: '#BD8E5F', ink: '#fff' },
  Blue: { name: 'Blue Line', short: 'Blue', color: '#6585B3', family: 'Blue', pill: '#6585B3', ink: '#fff' },
  'Green-B': { ...G, name: 'Green Line B', short: 'Green B' },
  'Green-C': { ...G, name: 'Green Line C', short: 'Green C' },
  'Green-D': { ...G, name: 'Green Line D', short: 'Green D' },
  'Green-E': { ...G, name: 'Green Line E', short: 'Green E' },
};
const CR = { color: '#8E6C8B', family: 'Commuter Rail', pill: '#8E6C8B', ink: '#fff' };   // MBTA purple, lifted for the night map
export const FAMILIES = { Red: LINES.Red, Orange: LINES.Orange, Blue: LINES.Blue, Green: { ...G, name: 'Green Line', short: 'Green' },
  Mattapan: LINES.Mattapan, 'Commuter Rail': { ...CR, name: 'Commuter Rail', short: 'Commuter Rail' } };
export const lineOf = (rid) => LINES[rid] ?? FAMILIES[rid]
  ?? (String(rid).startsWith('CR-') ? { ...CR, name: `${rid.slice(3).replace(/([a-z])([A-Z])/g, '$1 $2')} Line`, short: rid.slice(3).replace(/([a-z])([A-Z])/g, '$1 $2') } : null)
  ?? { name: rid, short: rid, color: '#9aa4b5', family: rid, pill: '#5f6b7f', ink: '#fff' };
export const pillHTML = (rid, label) => {
  const l = lineOf(rid);
  return `<span class="pill" style="--c:${l.pill};--i:${l.ink}">${label ?? l.short}</span>`;
};

