// Line names and colours, shared by the map, the board and the matched-graph diagram. No DOM here.
// `color` is the MBTA hue lifted slightly to hold contrast on the night map; `pill` is the official
// MBTA color with an ink that passes contrast for text.
const G = { color: '#2BB062', family: 'Green', pill: '#00843D', ink: '#fff' };
export const LINES = {
  Red: { name: 'Red Line', short: 'Red', color: '#F0473B', family: 'Red', pill: '#DA291C', ink: '#fff' },
  Mattapan: { name: 'Mattapan Line', short: 'Mattapan', color: '#F0473B', family: 'Mattapan', pill: '#DA291C', ink: '#fff' },
  Orange: { name: 'Orange Line', short: 'Orange', color: '#F7951F', family: 'Orange', pill: '#ED8B00', ink: '#1d1100' },
  Blue: { name: 'Blue Line', short: 'Blue', color: '#4B8BF0', family: 'Blue', pill: '#003DA5', ink: '#fff' },
  'Green-B': { ...G, name: 'Green Line B', short: 'Green B' },
  'Green-C': { ...G, name: 'Green Line C', short: 'Green C' },
  'Green-D': { ...G, name: 'Green Line D', short: 'Green D' },
  'Green-E': { ...G, name: 'Green Line E', short: 'Green E' },
};
const CR = { color: '#B267D6', family: 'Commuter Rail', pill: '#80276C', ink: '#fff' };   // MBTA purple, lifted for the night map
export const FAMILIES = { Red: LINES.Red, Orange: LINES.Orange, Blue: LINES.Blue, Green: { ...G, name: 'Green Line', short: 'Green' },
  Mattapan: LINES.Mattapan, 'Commuter Rail': { ...CR, name: 'Commuter Rail', short: 'Commuter Rail' } };
export const lineOf = (rid) => LINES[rid] ?? FAMILIES[rid]
  ?? (String(rid).startsWith('CR-') ? { ...CR, name: `${rid.slice(3).replace(/([a-z])([A-Z])/g, '$1 $2')} Line`, short: rid.slice(3).replace(/([a-z])([A-Z])/g, '$1 $2') } : null)
  ?? { name: rid, short: rid, color: '#9aa4b5', family: rid, pill: '#5f6b7f', ink: '#fff' };
export const pillHTML = (rid, label) => {
  const l = lineOf(rid);
  return `<span class="pill" style="--c:${l.pill};--i:${l.ink}">${label ?? l.short}</span>`;
};

