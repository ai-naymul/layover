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
const svg = document.createElementNS(NS, 'svg');
svg.setAttribute('width', '100%'); svg.setAttribute('height', '100%');
mapEl.appendChild(svg);

// ---- projection: fit stop lon/lat into the viewport (equirectangular, lat-corrected) ----
function makeProjection() {
  const pts = DATA.stops.filter((s) => s.lon);
  const lons = pts.map((s) => s.lon), lats = pts.map((s) => s.lat);
  const minLon = Math.min(...lons), maxLon = Math.max(...lons), minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
  const W = mapEl.clientWidth, H = mapEl.clientHeight, pad = Math.min(W, H) * 0.08;
  const w = (maxLon - minLon) * k, h = (maxLat - minLat);
  const s = Math.min((W - 2 * pad) / w, (H - 2 * pad) / h);
  const ox = (W - w * s) / 2, oy = (H - h * s) / 2;
  return (lon, lat) => [ox + (lon - minLon) * k * s, H - oy - (lat - minLat) * s];
}

function el(tag, attrs) { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; }

function render() {
  proj = makeProjection();
  svg.textContent = '';
  // glow filter for breaks
  const defs = el('defs', {});
  defs.innerHTML = `<filter id="glow" x="-80%" y="-80%" width="260%" height="260%">
    <feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`;
  svg.appendChild(defs);
  // lines
  for (const l of Object.values(DATA.lines)) {
    const d = l.coords.map((c, i) => `${i ? 'L' : 'M'}${proj(c[0], c[1]).join(' ')}`).join(' ');
    svg.appendChild(el('path', { d, fill: 'none', stroke: l.color, 'stroke-width': 3.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: 0.92 }));
  }
  // stops
  const gStops = el('g', {});
  for (const s of DATA.stops) { if (!s.lon) continue; const [x, y] = proj(s.lon, s.lat); gStops.appendChild(el('circle', { cx: x, cy: y, r: 2.4, fill: '#0a0d14', stroke: '#cdd6e4', 'stroke-width': 1 })); }
  svg.appendChild(gStops);
  // affected (hybrid) + breaks layers
  svg.appendChild(el('g', { id: 'affected' }));
  svg.appendChild(el('g', { id: 'breaks' }));
  paintBreaks(); paintAffected();
}

function paintBreaks() {
  const g = svg.querySelector('#breaks'); if (!g) return; g.textContent = '';
  const byStop = new Map();
  for (const b of breaks) { const k = b.at; if (!byStop.has(k)) byStop.set(k, b); }
  [...byStop.values()].forEach((b, i) => {
    const [x, y] = proj(b.lon, b.lat);
    const halo = el('circle', { cx: x, cy: y, r: 13, fill: '#ff453a', opacity: 0.18, filter: 'url(#glow)' });
    halo.classList.add('halo');
    const dot = el('circle', { cx: x, cy: y, r: 6.5, fill: '#ff453a', stroke: '#fff', 'stroke-width': 1.5, cursor: 'pointer' });
    dot.style.setProperty('--d', `${i * 22}ms`); dot.classList.add('brk');
    dot.addEventListener('click', () => openInspect(b));
    g.append(halo, dot);
  });
}

function paintAffected(stops) {
  const g = svg.querySelector('#affected'); if (!g) return; g.textContent = '';
  for (const s of (stops || [])) { if (!s || !s.lon) continue; const [x, y] = proj(s.lon, s.lat); g.appendChild(el('circle', { cx: x, cy: y, r: 10, fill: 'none', stroke: '#7fb0ff', 'stroke-width': 2, opacity: 0.9 })); }
}

async function refresh() {
  breaks = mode === 'live' ? await rpc('cascade') : [];
  countEl.textContent = breaks.length;
  countEl.classList.toggle('calm', breaks.length === 0);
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
