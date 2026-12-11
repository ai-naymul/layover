import { hms, mss } from './fmt.js';
import { lineOf } from './lines.js';

const esc = (s) => String(s ?? '').replace(/[\u2013\u2014]/g, ', ').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
const wrap = (text, limit = 17) => String(text ?? '').match(new RegExp(`.{1,${limit}}(?:\\s|$)|.{1,${limit}}`, 'g'))?.map((s) => s.trim()) ?? [];
const clock = (t) => t == null ? 'unavailable' : hms(t).replace(/ (AM|PM)$/, '');
const tripId = (id) => String(id).length > 12 ? `...${String(id).slice(-9)}` : id;

// Positions describe reading order only. Every node, edge, label and time comes from path.cypher.
// Shared stations, platforms and relationships appear once, using their actual Relate IDs.
export function layoutMatchedPath(graph, width) {
  const W = Math.max(320, Math.floor(width)), wide = W >= 620;
  const r = graph.roles, nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const left = 64, right = W - 64, y = wide ? 100 : 94, second = wide ? y : 296;
  const arrivalX = wide ? W / 3 : right, connectX = wide ? W * 2 / 3 : left;
  const nextY = wide ? 350 : 492;
  const spots = new Map();
  const put = (id, x, y) => { if (id != null && !spots.has(id)) spots.set(id, { x, y }); };
  put(r.feeder, left, y); put(r.arrival, arrivalX, y);
  put(r.connecting, connectX, second); put(r.missed, right, second);
  put(r.next, right, nextY); put(r.nextStop, connectX, nextY);
  const links = (type) => graph.relationships.filter((e) => e.type === type);
  for (const e of links('ON')) {
    const s = spots.get(e.source);
    put(e.target, s.x, s.y - 72);
  }
  for (const e of links('AT')) {
    const shared = links('AT').filter((a) => a.target === e.target).length > 1;
    const s = spots.get(e.source);
    put(e.target, shared ? (wide ? W / 2 : left) : s.x,
      shared ? (wide ? 186 : 368) : s.y + 72);
  }
  const positioned = graph.nodes.map((n) => {
    const kind = n.labels[0], p = n.properties;
    const role = n.id === r.feeder ? 'Late train' : n.id === r.missed ? 'Missed train' : 'Next train';
    const label = kind === 'Trip' ? [role, ...wrap(`to ${p.headsign}`), `Trip ${tripId(p.id)}`]
      : kind === 'Stop' ? ['Platform', ...wrap(p.name ?? p.id)]
      : kind === 'Line' ? ['Line', ...wrap(lineOf(p.id)?.name ?? p.id)] : ['Station', ...wrap(p.name)];
    const line = kind === 'Trip' ? nodes.get(links('ON').find((e) => e.source === n.id)?.target) : n;
    const color = /^#[0-9a-f]{6}$/i.test(line?.properties.color) ? line.properties.color : '#a6afbe';
    return { ...n, ...spots.get(n.id), kind, label, color, w: 112, h: Math.max(kind === 'Trip' ? 60 : 36, label.length * 13 + 12) };
  });
  const byId = new Map(positioned.map((n) => [n.id, n]));
  const edges = graph.relationships.map((e) => {
    const a = byId.get(e.source), b = byId.get(e.target), p = e.properties;
    const ax = a.x, ay = a.y, bx = b.x, by = b.y;
    const al = ax - a.w / 2, ar = ax + a.w / 2, bl = bx - b.w / 2, br = bx + b.w / 2;
    const ab = ay + a.h / 2, bt = by - b.h / 2;
    let d, lx, ly, label = [e.type];
    if (e.type === 'STOPS_AT') {
      const arrival = e.source === r.feeder;
      label.push(`${arrival ? 'arr' : p.rd != null ? 'dep' : 'due'} ${clock(arrival ? p.ra : p.rd ?? p.sd)}`);
      if (!arrival) label.push(`timetable ${clock(p.sd)}`);
      if (ay === by) {
        const forward = ax < bx;
        d = `M${forward ? ar : al} ${ay} H${forward ? bl : br}`;
        lx = (ax + bx) / 2; ly = ay - 25;
      } else {
        const bend = wide ? bx + 76 : bx + 102;
        d = `M${al} ${ay} H${bend} V${by + b.h / 2 + 10} H${bx} V${by + b.h / 2}`;
        lx = wide ? (al + bend) / 2 : left + 55; ly = ay - 34;
      }
    } else if (e.type === 'TRANSFER' && e.source === e.target) {
      // a change on one shared platform: a small loop beside it, on whichever side has room
      const side = ax > W / 2 ? -1 : 1, edge = ax + side * a.w / 2;
      label.push(`${mss(p.min_time)} same`, 'platform');
      d = `M${edge} ${ay - 10} C ${edge + side * 34} ${ay - 34}, ${edge + side * 34} ${ay + 34}, ${edge} ${ay + 10}`;
      lx = edge + side * 40 + (side < 0 ? -46 : 0); ly = ay - 6;
    } else if (e.type === 'TRANSFER') {
      label.push(`${mss(p.min_time)} walk`);
      if (ay === by) {
        d = `M${ar} ${ay} H${bl}`; lx = (ax + bx) / 2; ly = ay - 25;
      } else {
        const rail = W - 3, bendY = (ay + by) / 2;
        d = `M${ar} ${ay} H${rail} V${bendY} H${bx} V${bt}`;
        lx = W / 2; ly = bendY - 18;
      }
    } else if (e.type === 'PLANS') {
      const railY = wide ? 266 : 424;
      d = `M${al} ${ay} H3 V${railY} H${bx} V${by + b.h / 2}`;
      lx = W / 2; ly = railY - 6;
    } else if (e.type === 'ON') {
      if (ax === bx && ay - by < 120) {
        d = `M${ax} ${ay - a.h / 2} V${by + b.h / 2}`;
        lx = ax + 18; ly = (ay - a.h / 2 + by + b.h / 2) / 2 + 4;
      } else {
        d = `M${ar} ${ay} H${W - 3} V${by} H${br}`;
        lx = W - 20; ly = (ay + by) / 2;
      }
    } else {
      if (ax === bx) {
        d = `M${ax} ${ab} V${bt}`; lx = ax + 18; ly = (ab + bt) / 2 + 4;
      } else {
        const bend = wide ? (ay + by) / 2 : ay + 72;
        const railX = wide ? bx : 142;
        d = `M${ax} ${ab} V${bend} H${railX} V${by} H${br}`;
        lx = wide ? (ax + bx) / 2 : railX + 16; ly = wide ? bend - 5 : by - 8;
      }
    }
    return { ...e, d, lx, ly, label };
  });
  const H = Math.max(...positioned.map((n) => n.y + n.h / 2)) + 12;
  return { width: W, height: H, nodes: positioned, edges, wide };
}

export function matchedPathHTML(graph, width) {
  const g = layoutMatchedPath(graph, width);
  const marker = `matched-arrow-${graph.roles.feeder}-${graph.roles.missed}`;
  const next = graph.roles.next != null ? 'The next train is below.' : 'No next train matched.';
  return `<svg class="matched-graph" viewBox="0 0 ${g.width} ${g.height}" role="img" aria-label="The subgraph Relate matched. Late train, arrival platform, transfer walk, connecting platform, missed train. ${next}">
    <defs><marker id="${marker}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#a6afbe"/></marker></defs>
    ${g.edges.map((e) => `<g class="matched-edge" data-relationship-id="${e.id}" data-type="${esc(e.type)}"><title>${esc(e.label.join(', '))}</title>
      <path d="${e.d}" marker-end="url(#${marker})"/>
      <text x="${e.lx}" y="${e.ly}">${e.label.map((l, i) => `<tspan x="${e.lx}" dy="${i ? 13 : 0}">${esc(l)}</tspan>`).join('')}</text></g>`).join('')}
    ${g.nodes.map((n) => `<g class="matched-node kind-${n.kind.toLowerCase()}" data-node-id="${n.id}" data-kind="${n.kind}" style="--node-color:${n.color}">
      <title>${esc(`${n.kind === 'Stop' ? 'Platform' : n.kind} ${n.properties.id}${n.properties.headsign ? ` to ${n.properties.headsign}` : n.properties.name ? `, ${n.properties.name}` : ''}`)}</title>
      <rect x="${n.x - n.w / 2}" y="${n.y - n.h / 2}" width="${n.w}" height="${n.h}" rx="8"/>
      <text x="${n.x}" y="${n.y - (n.label.length - 1) * 6.5 + 4}">${n.label.map((l, i) => `<tspan x="${n.x}" dy="${i ? 13 : 0}">${esc(l)}</tspan>`).join('')}</text></g>`).join('')}
  </svg>${graph.relationships.some((e) => e.type === 'STOPS_AT' && e.source !== graph.roles.feeder && e.properties.rd == null)
    ? '<p class="dim">Times marked "due": timetable, no prediction yet.</p>' : ''}`;
}

// The four decisive entities stay visible beside the story and controls.
// The full returned subgraph remains available below, including PLANS, ON and AT.
export function compactMatchedPathHTML(graph, width) {
  const W = Math.max(280, Math.floor(width)), r = graph.roles;
  const shared = r.arrival === r.connecting;          // a change on one shared platform
  const ids = shared ? [r.feeder, r.arrival, r.missed] : [r.feeder, r.arrival, r.connecting, r.missed];
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const positions = new Map(shared
    ? [[r.feeder, [58, 62]], [r.arrival, [W - 58, 122]], [r.missed, [58, 182]]]
    : [[r.feeder, [58, 62]], [r.arrival, [W - 58, 62]], [r.connecting, [W - 58, 182]], [r.missed, [58, 182]]]);
  const edges = graph.relationships.filter((e) => ['STOPS_AT', 'TRANSFER'].includes(e.type) && ids.includes(e.source) && ids.includes(e.target));
  const marker = `compact-arrow-${r.feeder}-${r.missed}`;
  return `<svg class="matched-graph compact-graph" viewBox="0 0 ${W} 250" role="img" aria-label="What Relate matched: the feeder arrival, transfer walk and connecting departure">
    <defs><marker id="${marker}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#a6afbe"/></marker></defs>
    ${edges.map((e) => {
      const [ax, ay] = positions.get(e.source), [bx, by] = positions.get(e.target);
      const transfer = e.type === 'TRANSFER';
      if (transfer && e.source === e.target) {
        return `<g class="matched-edge" data-relationship-id="${e.id}"><path d="M${ax - 20} ${ay + 28} C ${ax - 20} ${ay + 58}, ${ax + 20} ${ay + 58}, ${ax + 20} ${ay + 28}" marker-end="url(#${marker})"/><text x="${ax}" y="${ay + 74}"><tspan x="${ax}">TRANSFER</tspan><tspan x="${ax}" dy="13">${esc(`${mss(e.properties.min_time)} same platform`)}</tspan></text></g>`;
      }
      const d = transfer ? `M${ax} ${ay + 28} V${by - 28}` : shared ? `M${ax + 56} ${ay} L${bx - 56} ${by}` : `M${ax + 56} ${ay} H${bx - 56}`;
      const lx = transfer ? W - 135 : W / 2, ly = transfer ? 117 : ay < 100 ? 13 : 226;
      const time = e.source === r.feeder ? `arr ${clock(e.properties.ra)}` : `${e.properties.rd == null ? 'due' : 'dep'} ${clock(e.properties.rd ?? e.properties.sd)}`;
      return `<g class="matched-edge" data-relationship-id="${e.id}"><path d="${d}" marker-end="url(#${marker})"/><text x="${lx}" y="${ly}"><tspan x="${lx}">${e.type}</tspan><tspan x="${lx}" dy="13">${esc(transfer ? `${mss(e.properties.min_time)} walk` : time)}</tspan></text></g>`;
    }).join('')}
    ${ids.map((id) => {
      const n = nodes.get(id), [x, y] = positions.get(id), trip = n.labels.includes('Trip');
      const tripFor = id === r.arrival ? r.feeder : id === r.connecting ? r.missed : id;
      const on = graph.relationships.find((e) => e.type === 'ON' && e.source === tripFor);
      const line = lineOf(nodes.get(on?.target)?.properties.id)?.short ?? 'Train';
      const at = graph.relationships.find((e) => e.type === 'AT' && e.source === id);
      const station = nodes.get(at?.target)?.properties.name ?? n.properties.name ?? n.properties.id;
      // human labels; the Relate IDs stay in the tooltip
      const label = trip ? [`${line} train`, ...(n.properties.headsign && n.properties.headsign !== line ? wrap(`to ${n.properties.headsign}`, 15) : [])] : [...wrap(station, 15), `${line} platform`];
      return `<g class="matched-node" data-node-id="${id}"><title>${esc(`Relate ${n.labels[0]} node ${n.properties.id}${n.properties.headsign ? `, to ${n.properties.headsign}` : ''}`)}</title><rect x="${x - 56}" y="${y - 28}" width="112" height="56" rx="7"/><text x="${x}" y="${y - (label.length - 1) * 6.5 + 4}">${label.map((l, i) => `<tspan x="${x}" dy="${i ? 13 : 0}">${esc(l)}</tspan>`).join('')}</text></g>`;
    }).join('')}
  </svg><details class="matched-all"><summary>All matched entities and next chance</summary>${matchedPathHTML(graph, width)}</details>`;
}
