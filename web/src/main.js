// Layover — a live, in-browser transit graph. Relate WASM (worker) runs the cascade + hybrid;
// the map is hand-drawn SVG (schematic, offline, no tiles) so every pixel + motion is ours.

const LINE_NAMES = { Red: 'Red', Orange: 'Orange', Blue: 'Blue', 'Green-B': 'Green', 'Green-C': 'Green', 'Green-D': 'Green', 'Green-E': 'Green', Mattapan: 'Mattapan' };
const NS = 'http://www.w3.org/2000/svg';

// ---- Relate WASM worker (off the main thread) ----
const worker = new Worker(new URL('./relate.worker.js', import.meta.url));
let seq = 0; const pending = new Map();
worker.onmessage = (e) => { const { id, ok, result, error } = e.data; const p = pending.get(id); pending.delete(id); ok ? p.resolve(result) : p.reject(error); };
const rpc = (type, payload) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); worker.postMessage({ id, type, payload }); });

const $ = (s) => document.querySelector(s);
const engine = $('#engine'), countEl = $('#breakCount');

let DATA, breaks = [], mode = 'live', proj;
const mapEl = $('#map');
const coreglow = document.createElement('div'); coreglow.className = 'coreglow'; document.body.appendChild(coreglow);
const svg = document.createElementNS(NS, 'svg');
svg.setAttribute('width', '100%'); svg.setAttribute('height', '100%');
mapEl.appendChild(svg);

// ---- projection: fit stop lon/lat into the viewport (equirectangular, lat-corrected) ----
function makeProjection() {
  const pts = DATA.stops.filter((s) => s.lon);
  const lons = pts.map((s) => s.lon), lats = pts.map((s) => s.lat);
  const minLon = Math.min(...lons), maxLon = Math.max(...lons), minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
  const W = mapEl.clientWidth, H = mapEl.clientHeight, pad = Math.min(W, H) * 0.06;
  const w = (maxLon - minLon) * k, h = (maxLat - minLat);
  const s = Math.min((W - 2 * pad) / w, (H - 2 * pad) / h);
  const bias = W > 760 ? W * 0.06 : 0;                 // nudge right to balance the left panels
  const ox = (W - w * s) / 2 + bias, oy = (H - h * s) / 2;
  return (lon, lat) => [ox + (lon - minLon) * k * s, H - oy - (lat - minLat) * s];
}

function el(tag, attrs) { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; }

function render() {
  proj = makeProjection();
  svg.textContent = '';
  const defs = el('defs', {});
  defs.innerHTML = `
    <filter id="glow" x="-120%" y="-120%" width="340%" height="340%"><feGaussianBlur stdDeviation="7" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    <filter id="lineglow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="3.2"/></filter>`;
  svg.appendChild(defs);

  // interchange stations = stops that carry a transfer
  const interchange = new Set();
  for (const t of DATA.transfers) { interchange.add(t.a); interchange.add(t.b); }

  // lines: a soft wide glow underlay + the crisp line on top (neon transit look)
  const glowG = el('g', { filter: 'url(#lineglow)', opacity: '0.55' });
  const lineG = el('g', {});
  for (const l of Object.values(DATA.lines)) {
    const d = l.coords.map((c, i) => `${i ? 'L' : 'M'}${proj(c[0], c[1]).join(' ')}`).join(' ');
    glowG.appendChild(el('path', { d, fill: 'none', stroke: l.color, 'stroke-width': 8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    const p = el('path', { d, fill: 'none', stroke: l.color, 'stroke-width': 4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    p.classList.add('draw');                              // one orchestrated reveal
    const len = Math.max(1, Math.round(p.getTotalLength?.() || 1200));
    p.style.setProperty('--len', len);
    lineG.appendChild(p);
  }
  svg.append(glowG, lineG);

  // stations: interchanges larger + white, others small + subtle
  const gStops = el('g', { class: 'stations' });
  for (const s of DATA.stops) {
    if (!s.lon) continue; const [x, y] = proj(s.lon, s.lat);
    const big = interchange.has(s.id);
    gStops.appendChild(el('circle', { cx: x, cy: y, r: big ? 4.2 : 2.1,
      fill: big ? '#eef3fb' : '#0a0d14', stroke: big ? '#0a0d14' : '#aeb8c9', 'stroke-width': big ? 1.4 : 0.9 }));
  }
  svg.appendChild(gStops);

  svg.appendChild(el('g', { id: 'affected' }));
  svg.appendChild(el('g', { id: 'breaks' }));
  paintBreaks(); paintAffected();
}

function paintBreaks() {
  const g = svg.querySelector('#breaks'); if (!g) return; g.textContent = '';
  // 1) count broken connections per transfer stop
  const byStop = new Map();
  for (const b of breaks) {
    if (!byStop.has(b.at)) { const [x, y] = proj(b.lon, b.lat); byStop.set(b.at, { rep: b, x, y, n: 0 }); }
    byStop.get(b.at).n++;
  }
  // 2) merge stops that sit within ~26px on screen (Park St / Downtown Crossing / State overlap) into one hub
  const hubs = [];
  for (const s of byStop.values()) {
    const h = hubs.find((h) => Math.hypot(h.x - s.x, h.y - s.y) < 26);
    if (h) { h.n += s.n; } else hubs.push({ ...s });
  }
  hubs.sort((a, b) => b.n - a.n).forEach((h, i) => {
    const r = 7 + Math.min(13, h.n * 0.7);
    const halo = el('circle', { cx: h.x, cy: h.y, r: r + 16, fill: '#ff453a', opacity: 0.22, filter: 'url(#glow)' });
    halo.classList.add('halo');
    const dot = el('circle', { cx: h.x, cy: h.y, r, fill: '#ff453a', stroke: '#fff', 'stroke-width': 2, cursor: 'pointer' });
    dot.style.setProperty('--d', `${i * 60}ms`); dot.classList.add('brk');
    dot.addEventListener('click', () => openInspect(h.rep));
    const label = el('text', { x: h.x, y: h.y + 0.5, 'text-anchor': 'middle', 'dominant-baseline': 'middle',
      fill: '#fff', 'font-size': r > 12 ? 12 : 10, 'font-weight': '800', 'pointer-events': 'none' });
    label.textContent = h.n;
    g.append(halo, dot, label);
  });
}

function paintAffected(stops) {
  const g = svg.querySelector('#affected'); if (!g) return; g.textContent = '';
  for (const s of (stops || [])) {
    if (!s || !s.lon) continue; const [x, y] = proj(s.lon, s.lat);
    g.appendChild(el('circle', { cx: x, cy: y, r: 14, fill: '#4a90ff', opacity: 0.16, filter: 'url(#glow)' }));
    g.appendChild(el('circle', { cx: x, cy: y, r: 9, fill: 'none', stroke: '#9ecbff', 'stroke-width': 2.5, opacity: 0.95 }));
  }
}

async function refresh() {
  breaks = mode === 'live' ? await rpc('cascade') : [];
  countEl.textContent = breaks.length;
  countEl.classList.toggle('calm', breaks.length === 0);
  coreglow.classList.toggle('alarm', breaks.length > 0);
  paintBreaks();
}

async function boot() {
  DATA = await fetch('./demo.json').then((r) => r.json());
  render();
  buildLegend(); wireChips();
  const t0 = performance.now();
  const info = await rpc('build', DATA);
  engine.textContent = `Relate ${info.version} · ${info.stops} stops · in-browser · ${Math.round(performance.now() - t0)} ms`;
  await refresh();
}
boot();
addEventListener('resize', () => { if (DATA) render(); });

function buildLegend() {
  const seen = new Set();
  $('#legend').innerHTML = Object.entries(DATA.lines).map(([rid, l]) => { const n = LINE_NAMES[rid] || rid; if (seen.has(n)) return ''; seen.add(n); return `<div class="row"><span class="swatch" style="background:${l.color}"></span>${n}</div>`; }).join('')
    + `<div class="row"><span class="swatch" style="background:#ff453a;height:8px;width:8px;border-radius:50%"></span>missed connection</div>`;
}

$('#mode').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; mode = b.dataset.mode; [...$('#mode').children].forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', on); }); refresh(); });

function wireChips() {
  $('#chips').innerHTML = (DATA.chips || []).map((c, i) => `<button data-i="${i}">${c.label}</button>`).join('');
  $('#chips').addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const on = !b.classList.contains('on');
    [...$('#chips').children].forEach((x) => x.classList.remove('on'));
    if (!on) { paintAffected([]); return; }
    b.classList.add('on');
    const res = await rpc('hybrid', { qvec: DATA.chips[+b.dataset.i].emb });
    const top = res[0];
    paintAffected(top?.stops || []);
    if (top) toast(`${top.header}  ·  matched ${top.score}`);
  });
}

function lineColor(r) { return (DATA.lines[r] || { color: '#999' }).color; }
function openInspect(b) {
  $('#inspect').querySelector('.inspect-body').innerHTML = `
    <h3>Missed connection</h3>
    <div class="path"><span class="pill-line" style="background:${lineColor(b.feeder)}">${LINE_NAMES[b.feeder] || b.feeder}</span>
      runs late into <b>${b.at}</b> → you miss the
      <span class="pill-line" style="background:${lineColor(b.connect)}">${LINE_NAMES[b.connect] || b.connect}</span>
      toward ${b.dest} by <span class="miss">${b.short_by}s</span>.</div>
    <pre>MATCH (ta:Trip)-[eA:STOPS_AT]->(s)-[x:TRANSFER]->(s2)<-[eB:STOPS_AT]-(tb:Trip)
WHERE eB.sd >= eA.sa + x.min_time   // scheduled to connect
  AND eB.rd <  eA.ra + x.min_time   // but live, you miss it
RETURN s, s2, (eA.ra + x.min_time - eB.rd) AS short_by</pre>`;
  $('#inspect').hidden = false;
}
$('#inspectClose').addEventListener('click', () => ($('#inspect').hidden = true));

function toast(msg) {
  let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'panel'; document.body.appendChild(t);
    Object.assign(t.style, { position: 'fixed', left: '50%', bottom: '24px', transform: 'translateX(-50%)', zIndex: 20, maxWidth: '520px', fontSize: '13px', textAlign: 'center', transition: 'opacity .25s ease' }); }
  t.textContent = msg; t.style.opacity = '1'; clearTimeout(t._h); t._h = setTimeout(() => (t.style.opacity = '0'), 4200);
}
