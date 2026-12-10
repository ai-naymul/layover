// The map: hand-drawn SVG with a real camera. Lines live in world space (one transform per frame);
// everything you read or touch (stations, labels, trains, markers) lives in screen space so it
// stays crisp and the same size at any zoom.
import { tween, decay, ease, lerp, clamp, reducedMotion } from './anim.js';

const NS = 'http://www.w3.org/2000/svg';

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

const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  parent?.appendChild(n);
  return n;
};
const LABEL_FONT = '600 11.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
const measure = (() => {
  const ctx = document.createElement('canvas').getContext('2d');
  return (text) => { ctx.font = LABEL_FONT; return ctx.measureText(text).width; };
})();

export class TransitMap {
  constructor(host, data, hooks = {}) {
    this.host = host;
    this.hooks = hooks;
    this.svg = el('svg', { class: 'map-svg', role: 'application', 'aria-label': 'Map of the MBTA subway. Drag to pan, scroll or pinch to zoom.' }, host);

    // equirectangular world space, corrected for Boston's latitude
    const lats = data.stations.map((s) => s.lat), lons = data.stations.map((s) => s.lon);
    const lonMin = Math.min(...lons), latMax = Math.max(...lats);
    const kx = Math.cos(((Math.min(...lats) + latMax) / 2) * (Math.PI / 180));
    this.world = (lon, lat) => [(lon - lonMin) * kx * 4000, (latMax - lat) * 4000];

    this.stations = new Map();                         // keyed by parent-station id
    for (const s of data.stations) {
      const [wx, wy] = this.world(s.lon, s.lat);
      const families = new Set(s.lines.map((r) => lineOf(r).family));
      this.stations.set(s.id, { ...s, wx, wy, families, inter: families.size > 1, prio: 3 });
    }
    this.stopStation = new Map(data.stops.map((s) => [s.id, s.station]));
    const all = [...this.stations.values()];
    // frame the subway and light rail; commuter rail lines run far beyond it and simply leave the frame
    const core = all.filter((s) => [...s.families].some((f) => f !== 'Commuter Rail'));
    this.bbox = boxOf(core.length ? core : all);
    this.center = all.find((s) => s.name === 'Downtown Crossing') ?? all[0];

    this.cam = { k: 1, x: 0, y: 0 };
    this.region = { x: 0, y: 0, w: host.clientWidth, h: host.clientHeight };
    this.fitK = 1;
    this.trains = new Map();
    this.markers = new Map();
    this.arcs = new Map();
    this.selectedArcs = new Map();
    this.fx = new Set();
    this.corridorItems = [];
    this.forced = new Set();

    this.build(data);
    this.bindGestures();
    this.bindHover();
  }

  build(data) {
    const svg = this.svg;
    const defs = el('defs', {}, svg);
    defs.innerHTML = `
      <radialGradient id="g-alarm"><stop offset="0" stop-color="#ff453a" stop-opacity=".55"/><stop offset="1" stop-color="#ff453a" stop-opacity="0"/></radialGradient>
      <radialGradient id="g-corridor"><stop offset="0" stop-color="#bf5af2" stop-opacity=".7"/><stop offset="1" stop-color="#bf5af2" stop-opacity="0"/></radialGradient>
      <radialGradient id="g-late"><stop offset="0" stop-color="#ffd60a" stop-opacity=".5"/><stop offset="1" stop-color="#ffd60a" stop-opacity="0"/></radialGradient>
      <clipPath id="reveal" clipPathUnits="userSpaceOnUse"><circle id="reveal-c" cx="${this.center.wx}" cy="${this.center.wy}" r="99999"/></clipPath>`;
    this.revealCircle = defs.querySelector('#reveal-c');

    this.gWorld = el('g', { class: 'world' }, svg);
    const lines = el('g', { 'clip-path': 'url(#reveal)' }, this.gWorld);
    const glow = el('g', { class: 'line-glow' }, lines);
    const crisp = el('g', { class: 'line-crisp' }, lines);
    // Green underneath, so Red/Orange/Blue read clearly through downtown
    const order = Object.keys(data.lines).sort((a, b) => (lineOf(b).family === 'Green') - (lineOf(a).family === 'Green'));
    const key = (lon, lat) => `${lon.toFixed(5)},${lat.toFixed(5)}`;
    const byCoord = new Map([...this.stations.values()].map((s) => [key(s.lon, s.lat), s]));
    const nbrs = new Map();
    for (const rid of order) {
      for (const path of data.lines[rid].paths) {
        const d = path.map(([lon, lat], i) => {
          const [x, y] = this.world(lon, lat);
          const s = byCoord.get(key(lon, lat));
          const prev = i && byCoord.get(key(...path[i - 1]));
          if (s && prev) {
            if (!nbrs.has(s.name)) nbrs.set(s.name, new Set());
            if (!nbrs.has(prev.name)) nbrs.set(prev.name, new Set());
            nbrs.get(s.name).add(prev.name); nbrs.get(prev.name).add(s.name);
          }
          return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
        }).join('');
        const { color, family } = lineOf(rid);
        el('path', { d, stroke: color, class: 'lg', 'data-family': family }, glow);
        el('path', { d, stroke: color, class: 'lc', 'data-family': family }, crisp);
      }
    }
    for (const s of this.stations.values()) {
      s.terminal = (nbrs.get(s.name)?.size ?? 0) === 1;
      s.prio = s.inter ? 1 : s.terminal ? 2 : 3;
      if (!s.inter && [...s.families].every((f) => f === 'Green')) s.prio = 4;   // drawn, never scored: labelled last
    }

    this.gFx = el('g', { class: 'fx' }, svg);
    this.gArcs = el('g', { class: 'arcs' }, svg);
    this.gStations = el('g', { class: 'stations' }, svg);
    this.gTrains = el('g', { class: 'trains' }, svg);
    this.gMarkers = el('g', { class: 'markers' }, svg);       // hollow rings over the trains, badge on top
    this.gLabels = el('g', { class: 'labels' }, svg);

    for (const s of this.stations.values()) {
      s.g = el('g', { class: `st${s.inter ? ' inter' : ''}`, 'data-kind': 'station', 'data-key': s.id }, this.gStations);
      el('circle', { r: 9, class: 'hit' }, s.g);
      el('circle', { r: s.inter ? 4.4 : 2.5, class: 'dot' }, s.g);
      s.label = el('text', { class: `lbl${s.inter ? ' strong' : ''}` }, this.gLabels);
      s.label.textContent = s.name;
      s.lw = measure(s.name);
    }
    this.labelOrder = [...this.stations.values()];
  }

  // ---------- camera ----------
  setRegion(r) {
    this.region = r;
    this.fitK = this.fitBox(this.bbox, 24).k;
  }

  fitBox(b, pad = 40) {
    const R = this.region;
    const w = Math.max(b.x1 - b.x0, 1), h = Math.max(b.y1 - b.y0, 1);
    const k = Math.min((R.w - 2 * pad) / w, (R.h - 2 * pad) / h);
    return { k, x: R.x + (R.w - w * k) / 2 - b.x0 * k, y: R.y + (R.h - h * k) / 2 - b.y0 * k };
  }

  camFor(names, { pad = 70, maxZoom = 4.2, minSpan = 0 } = {}) {
    const pts = names.map((n) => this.stations.get(n)).filter(Boolean);
    if (!pts.length) return this.fitBox(this.bbox, 24);
    let b = boxOf(pts);
    if (minSpan) {                                   // keep context around a tight cluster
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      const w = Math.max(b.x1 - b.x0, minSpan), h = Math.max(b.y1 - b.y0, minSpan);
      b = { x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 };
    }
    const c = this.fitBox(b, pad);
    if (c.k > this.fitK * maxZoom) {
      const k = this.fitK * maxZoom, R = this.region;
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      return { k, x: R.x + R.w / 2 - cx * k, y: R.y + R.h / 2 - cy * k };
    }
    return c;
  }

  fitAll(animated = true) { this.flyTo(this.fitBox(this.bbox, 24), animated); }

  // Interpolate zoom in log space and the region's center point in world space, so a flight
  // reads as one continuous move; any gesture cancels it.
  flyTo(c, animated = true, duration = 1100) {
    this.stopMotion();
    if (!animated || reducedMotion()) { this.cam = c; this.place(); return; }
    const a = { ...this.cam }, R = this.region;
    const cx = R.x + R.w / 2, cy = R.y + R.h / 2;
    const wa = [(cx - a.x) / a.k, (cy - a.y) / a.k], wb = [(cx - c.x) / c.k, (cy - c.y) / c.k];
    this.motion = tween(duration, (e) => {
      const k = Math.exp(lerp(Math.log(a.k), Math.log(c.k), e));
      this.cam = { k, x: cx - lerp(wa[0], wb[0], e) * k, y: cy - lerp(wa[1], wb[1], e) * k };
      this.place();
    }, { ease: ease.inOut });
  }

  stopMotion() { this.motion?.cancel(); this.motion = null; }

  zoomAt(px, py, f, animated = false) {
    const k0 = this.cam.k;
    const k = clamp(k0 * f, this.fitK * 0.15, this.fitK * 16);
    const c = { k, x: px - (px - this.cam.x) * (k / k0), y: py - (py - this.cam.y) * (k / k0) };
    if (animated) this.flyTo(c, true, 360);
    else { this.cam = c; this.place(); }
  }

  zoomBy(f) { const R = this.region; this.zoomAt(R.x + R.w / 2, R.y + R.h / 2, f, true); }

  keepInView() {                                    // never lose the network off-screen
    const { k } = this.cam, b = this.bbox, R = this.region, m = 90;
    const l = b.x0 * k + this.cam.x, r = b.x1 * k + this.cam.x, t = b.y0 * k + this.cam.y, bo = b.y1 * k + this.cam.y;
    if (r < R.x + m) this.cam.x += R.x + m - r;
    if (l > R.x + R.w - m) this.cam.x -= l - (R.x + R.w - m);
    if (bo < R.y + m) this.cam.y += R.y + m - bo;
    if (t > R.y + R.h - m) this.cam.y -= t - (R.y + R.h - m);
  }

  screen(wx, wy) { return [wx * this.cam.k + this.cam.x, wy * this.cam.k + this.cam.y]; }

  schedule() {
    if (this.frame || document.hidden) return;
    this.frame = requestAnimationFrame(() => this.flush());
  }

  flush() {
    this.frame = 0;
    if (document.hidden) return;
    if (this.cameraDirty) { this.cameraDirty = false; this.drawCamera(); }
    if (this.pendingMissed) {
      const [counts, walks] = this.pendingMissed; this.pendingMissed = null;
      this.drawMissed(counts, walks);
    }
    if (this.labelsDirty) { this.labelsDirty = false; this.drawLabels(); }
    if (this.pendingTrains) {
      const trains = this.pendingTrains; this.pendingTrains = null; this.drawTrains(trains);
    }
  }

  place() { this.cameraDirty = true; this.schedule(); }

  drawCamera() {
    this.keepInView();
    const { k, x, y } = this.cam;
    this.gWorld.setAttribute('transform', `matrix(${k} 0 0 ${k} ${x} ${y})`);
    const put = (it) => {
      it.sx = it.wx * k + x; it.sy = it.wy * k + y;
      const transform = `translate(${it.sx.toFixed(1)} ${it.sy.toFixed(1)})`;
      if (transform !== it.transform) { it.g.setAttribute('transform', transform); it.transform = transform; }
    };
    for (const s of this.stations.values()) put(s);
    for (const m of this.markers.values()) put(m);
    for (const t of this.trains.values()) if (t.visible) put(t);
    for (const f of this.fx) put(f);
    for (const c of this.corridorItems) put(c);
    this.placeArcs();
    this.labelsDirty = true;
    this.hooks.moved?.();
  }

  placeLabels() { this.labelsDirty = true; this.schedule(); }

  drawLabels() {
    const z = this.cam.k / this.fitK, R = this.region;
    // floating controls inside the map area (zoom buttons) are off limits for labels
    const fixed = (this.obstacles ?? []).map((o) => rect(o.left - 4, o.top - 4, o.width + 8, o.height + 8));
    // missed-connection rings and their count badges claim their space first, except from the stations the forecast
    // names (forced), whose labels may sit over a ring but never over another label or the map controls
    const rings = [];
    for (const m of this.markers.values()) {
      rings.push(rect(m.sx - m.r, m.sy - m.r, m.r * 2, m.r * 2));
      rings.push(rect(m.sx + m.bx - m.bw / 2, m.sy + m.by - 9, m.bw, 18));
    }
    const placed = [];
    const order = this.labelOrder.sort((a, b) => this.rank(a) - this.rank(b));
    for (const s of order) {
      const forced = this.forced.has(s.name);
      const want = forced || s.prio <= 2 || (z >= 2.4 && s.prio <= 3) || z >= 4;
      let shown = false;
      if (want && s.sx > R.x - 20 && s.sx < R.x + R.w + 20 && s.sy > R.y && s.sy < R.y + R.h) {
        const mk = this.markers.get(s.name);
        const r0 = mk ? mk.r + 2 : s.inter ? 8 : 6;
        const side = mk ? 10 : 4;                       // clear the badge at the ring's top-right
        for (const [dx, dy, anchor] of [[r0 + 3, side, 'start'], [-(r0 + 3), side, 'end'], [0, r0 + 14, 'middle'], [0, -(r0 + 5), 'middle']]) {
          const x0 = anchor === 'start' ? s.sx + dx : anchor === 'end' ? s.sx + dx - s.lw : s.sx - s.lw / 2;
          const box = rect(x0 - 2, s.sy + dy - 10, s.lw + 4, 13);
          if (box.x0 < R.x + 4 || box.x1 > R.x + R.w - 4) continue;
          if (fixed.some((p) => hit(p, box)) || placed.some((p) => hit(p, box)) || (!forced && rings.some((p) => hit(p, box)))) continue;
          placed.push(box);
          s.label.setAttribute('x', (s.sx + dx).toFixed(1));
          s.label.setAttribute('y', (s.sy + dy).toFixed(1));
          s.label.setAttribute('text-anchor', anchor);
          shown = true;
          break;
        }
      }
      s.label.classList.toggle('on', shown);
      s.label.classList.toggle('forced', forced);
    }
    this.labelBoxes = [...fixed, ...rings, ...placed];   // train tags steer around these
  }

  rank(s) { return this.forced.has(s.name) ? -1 : s.prio; }

  // ---------- reveal ----------
  reveal() {
    if (reducedMotion()) return;
    const dist = (s) => Math.hypot(s.wx - this.center.wx, s.wy - this.center.wy);
    const far = Math.max(...[...this.stations.values()].map(dist));
    for (const s of this.stations.values()) s.g.style.setProperty('--d', `${Math.round((dist(s) / far) * 1300)}ms`);
    this.svg.classList.add('revealing');
    tween(1500, (e) => this.revealCircle.setAttribute('r', (e * far * 1.05).toFixed(1)), {
      ease: ease.out, onDone: () => { this.revealCircle.setAttribute('r', '99999'); this.svg.classList.remove('revealing'); },
    });
  }

  // ---------- trains ----------
  setTrains(list) { this.pendingTrains = list; this.schedule(); }

  drawTrains(list) {
    const seen = new Set();
    const taken = [...(this.labelBoxes ?? [])];
    for (const s of list) {
      let tr = this.trains.get(s.id);
      if (!tr) {
        const g = el('g', { class: 'train', 'data-kind': 'train', 'data-key': s.id }, this.gTrains);
        el('circle', { r: 13, class: 'halo' }, g);
        el('circle', { r: 11, class: 'hit' }, g);
        el('circle', { r: 4.6, class: 'dot', fill: lineOf(s.route).color }, g);
        const tag = el('text', { class: 'tag', x: 8, y: 15 }, g);      // lower-right: badges own the upper-right
        tr = { g, tag, cls: '', text: '' };
        this.trains.set(s.id, tr);
      }
      if (!tr.visible) { tr.g.style.display = ''; tr.visible = true; }
      tr.wx = s.wx; tr.wy = s.wy; tr.state = s;
      const late = s.delay >= 180;
      const cls = `train${late ? ' late' : ''}${s.hot ? ' hot' : ''}${s.gone ? ' gone' : ''}${s.arrive ? ' arrive' : ''}`;
      if (cls !== tr.cls) { tr.g.setAttribute('class', cls); tr.cls = cls; }
      const text = s.gone ? 'missed' : late && s.hot ? `+${Math.round(s.delay / 60)} min` : '';
      if (text !== tr.text) { tr.tag.textContent = text; tr.text = text; tr.tw = text ? measure(text) * 0.92 : 0; }
      const opacity = s.fade.toFixed(2);
      if (opacity !== tr.opacity) { tr.g.style.opacity = opacity; tr.opacity = opacity; }
      tr.sx = s.wx * this.cam.k + this.cam.x; tr.sy = s.wy * this.cam.k + this.cam.y;
      const transform = `translate(${tr.sx.toFixed(1)} ${tr.sy.toFixed(1)})`;
      if (transform !== tr.transform) { tr.g.setAttribute('transform', transform); tr.transform = transform; }
      if (text) {                                    // a tag never sits on a station name: try 4 spots, else hide
        let spot = null;
        for (const [dx, dy, a] of [[8, 15, 'start'], [-8, 15, 'end'], [8, -8, 'start'], [-8, -8, 'end']]) {
          const x0 = a === 'start' ? tr.sx + dx : tr.sx + dx - tr.tw;
          const box = rect(x0 - 1, tr.sy + dy - 9, tr.tw + 2, 12);
          if (!taken.some((b) => hit(b, box))) { spot = [dx, dy, a, box]; break; }
        }
        const location = spot ? spot.slice(0, 3).join('|') : 'hidden';
        if (location !== tr.location) {
          tr.tag.style.display = spot ? '' : 'none';
          if (spot) { tr.tag.setAttribute('x', spot[0]); tr.tag.setAttribute('y', spot[1]); tr.tag.setAttribute('text-anchor', spot[2]); }
          tr.location = location;
        }
        if (spot) {
          taken.push(spot[3]);
        }
      }
      seen.add(s.id);
    }
    for (const [id, tr] of this.trains) if (!seen.has(id) && tr.visible) { tr.visible = false; tr.g.style.display = 'none'; }
  }

  // ---------- missed connections ----------
  // markers: Map station -> count of connections missed there so far; arcs: walks between stations
  setMissed(counts, walks) {
    this.pendingMissed = [counts, walks]; this.schedule();
  }

  drawMissed(counts, walks) {
    let changed = false;
    for (const [name, n] of counts) {
      const s = this.stations.get(name);
      if (!s) continue;
      let m = this.markers.get(name);
      if (!m) {
        const g = el('g', { class: 'mk', 'data-kind': 'marker', 'data-key': name }, this.gMarkers);
        el('circle', { class: 'halo', r: 30 }, g);
        const ring = el('circle', { class: 'ring', r: 13 }, g);
        const badge = el('g', {}, g);                                  // positioned by attribute...
        const inner = el('g', { class: 'badge' }, badge);              // ...animated by CSS
        const bg = el('rect', { class: 'b-bg', height: 18, rx: 9, y: -9 }, inner);
        const txt = el('text', { class: 'n', 'text-anchor': 'middle', 'dominant-baseline': 'central' }, inner);
        m = { g, ring, badge, inner, bg, txt, wx: s.wx, wy: s.wy, n: 0, r: 13 };
        this.markers.set(name, m);
        this.place1(m);
      }
      if (m.n !== n) {
        changed = true;
        m.r = 12 + Math.min(6, n * 0.45);
        m.ring.setAttribute('r', m.r.toFixed(1));
        m.txt.textContent = n;
        m.bw = 12 + String(n).length * 7;
        m.bg.setAttribute('width', m.bw);
        m.bg.setAttribute('x', -m.bw / 2);
        m.bx = m.r * 0.78; m.by = -m.r * 0.78;
        m.badge.setAttribute('transform', `translate(${m.bx.toFixed(1)} ${m.by.toFixed(1)})`);
        if (n > m.n && m.n && !reducedMotion()) m.inner.animate?.([
          { transform: 'scale(1)' }, { transform: 'scale(1.2)' }, { transform: 'scale(1)' },
        ], { duration: 350 });
        m.n = n;
      }
    }
    for (const [name, m] of this.markers) if (!counts.has(name)) { changed = true; m.g.remove(); this.markers.delete(name); }

    for (const w of walks) {
      if (this.arcs.has(w.key)) continue;
      const a = this.stations.get(w.a), b = this.stations.get(w.b);
      if (!a || !b) continue;
      const path = el('path', { class: 'walk' }, this.gArcs);
      this.arcs.set(w.key, { path, a, b });
    }
    const keep = new Set(walks.map((w) => w.key));
    for (const [k, arc] of this.arcs) if (!keep.has(k)) { arc.path.remove(); this.arcs.delete(k); }
    if (walks.length || this.arcs.size) this.placeArcs();
    if (changed) this.labelsDirty = true;
  }

  place1(it) {
    it.sx = it.wx * this.cam.k + this.cam.x; it.sy = it.wy * this.cam.k + this.cam.y;
    it.g.setAttribute('transform', `translate(${it.sx.toFixed(1)} ${it.sy.toFixed(1)})`);
  }

  placeArcs() {
    for (const { path, a, b } of [...this.arcs.values(), ...this.selectedArcs.values()]) {
      const [x1, y1] = this.screen(a.wx, a.wy), [x2, y2] = this.screen(b.wx, b.wy);
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, dx = x2 - x1, dy = y2 - y1;
      const bend = 0.32;
      path.setAttribute('d', a === b ? `M${x1 - 8} ${y1 - 8} C${x1 - 55} ${y1 - 65} ${x1 + 55} ${y1 - 65} ${x1 + 8} ${y1 - 8}`
        : `M${x1.toFixed(1)} ${y1.toFixed(1)} Q${(mx - dy * bend).toFixed(1)} ${(my + dx * bend).toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`);
    }
  }

  // the moment a late train pulls in after its connection has gone
  fire(stationName) {
    const s = this.stations.get(stationName);
    if (!s || reducedMotion()) return;
    const g = el('g', { class: 'shock' }, this.gFx);
    const ring = el('circle', { r: 8 }, g);
    const ring2 = el('circle', { r: 8, class: 'second' }, g);
    const it = { g, wx: s.wx, wy: s.wy };
    this.fx.add(it);
    this.place1(it);
    tween(1000, (e, p) => {
      ring.setAttribute('r', (8 + e * 44).toFixed(1));
      ring.style.opacity = (1 - e).toFixed(2);
      const p2 = Math.max(0, (p - 0.18) / 0.82);
      ring2.setAttribute('r', (8 + ease.out(p2) * 30).toFixed(1));
      ring2.style.opacity = (0.8 * (1 - p2)).toFixed(2);
    }, { ease: ease.out, onDone: () => { g.remove(); this.fx.delete(it); } });
  }

  // ---------- alert corridor (hybrid search) ----------
  setCorridor(sel) {
    for (const c of this.corridorItems) c.g.remove();
    this.corridorItems = [];
    this.svg.classList.toggle('corridor', !!sel);
    for (const s of this.stations.values()) s.g.classList.remove('in-corridor');
    if (!sel) { this.forced = new Set(this.baseForced ?? []); this.placeLabels(); return; }
    const first = this.stations.get(sel.stations[0]);
    const forced = new Set(this.baseForced ?? []);
    sel.stations.forEach((name) => {
      const s = this.stations.get(name);
      if (!s) return;
      s.g.classList.add('in-corridor');
      const g = el('g', { class: 'corr' }, this.gFx);
      el('circle', { r: 17, class: 'halo' }, g);
      el('circle', { r: 6.5, class: 'core' }, g);
      const d = first ? Math.hypot(s.wx - first.wx, s.wy - first.wy) : 0;
      g.style.setProperty('--d', `${Math.min(900, Math.round(d * 2.2))}ms`);
      const it = { g, wx: s.wx, wy: s.wy };
      this.corridorItems.push(it);
      this.place1(it);
      forced.add(name);
    });
    const byStation = new Map();
    for (const [name, rid] of sel.links) {
      if (!byStation.has(name)) byStation.set(name, new Set());
      byStation.get(name).add(lineOf(rid).family);
    }
    for (const [name, fams] of byStation) {
      const s = this.stations.get(name);
      if (!s) continue;
      const fam = [...fams][0];
      const color = Object.values(LINES).find((l) => l.family === fam)?.color ?? '#fff';
      const g = el('g', { class: 'spill' }, this.gFx);
      el('circle', { r: 12, stroke: color, class: 'ring' }, g);
      el('circle', { r: 18, stroke: color, class: 'ring outer' }, g);
      const it = { g, wx: s.wx, wy: s.wy };
      this.corridorItems.push(it);
      this.place1(it);
      forced.add(name);
    }
    this.forced = forced;
    this.placeLabels();
  }

  // ---------- focus (hovering a missed connection) ----------
  setSelectedPath(selection) {
    for (const { path } of this.selectedArcs.values()) path.remove();
    this.selectedArcs.clear();
    if (!selection) return;
    const a = this.stations.get(selection.walk?.a), b = this.stations.get(selection.walk?.b);
    if (a && b) {
      const path = el('path', { class: 'selected-walk' }, this.gArcs);
      this.selectedArcs.set('selected', { path, a, b });
      this.placeArcs();
    }
    this.setFocus(selection);
  }

  setFocus(f) {
    this.svg.classList.toggle('focus', !!f);
    for (const s of this.stations.values()) s.g.classList.toggle('hot', !!f && f.stations.includes(s.id));
    for (const [name, m] of this.markers) m.g.classList.toggle('hot', !!f && f.stations.includes(name));
    for (const arc of this.arcs.values()) arc.path.classList.toggle('hot', !!f && f.stations.includes(arc.a.id) && f.stations.includes(arc.b.id));
  }

  setBaseForced(names) {
    this.baseForced = new Set(names);
    const forced = new Set([...this.forced, ...names]);
    if (forced.size !== this.forced.size) {
      this.forced = forced; this.placeLabels();
    }
  }

  // ---------- input ----------
  bindGestures() {
    const svg = this.svg, pts = new Map();
    let samples = [], moved = false, pinch = null, downTarget = null, start = null;

    const pinchState = () => {
      const [a, b] = [...pts.values()];
      return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1, cam: { ...this.cam } };
    };

    svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      svg.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.stopMotion();
      this.hooks.interact?.();
      if (pts.size === 1) {
        moved = false; downTarget = e.target; start = { x: e.clientX, y: e.clientY };
        samples = [{ t: e.timeStamp, x: e.clientX, y: e.clientY }];
      } else if (pts.size === 2) { pinch = pinchState(); moved = true; }
    });

    svg.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (pts.size === 1) {
        if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return;   // tap hysteresis
        if (!moved) svg.classList.add('grabbing');
        moved = true;
        this.cam.x += dx; this.cam.y += dy;                       // 1:1 with the finger
        this.place();
        samples.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
        while (samples.length > 2 && e.timeStamp - samples[0].t > 90) samples.shift();
      } else if (pts.size === 2 && pinch) {
        const now = pinchState();
        const k = clamp(pinch.cam.k * (now.d / pinch.d), this.fitK * 0.15, this.fitK * 16);
        const wx = (pinch.mx - pinch.cam.x) / pinch.cam.k, wy = (pinch.my - pinch.cam.y) / pinch.cam.k;
        this.cam = { k, x: now.mx - wx * k, y: now.my - wy * k };
        this.place();
      }
    });

    const end = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size === 1) {                                         // pinch -> pan without a jump
        const [p] = pts.values();
        samples = [{ t: e.timeStamp, x: p.x, y: p.y }]; pinch = null;
        return;
      }
      if (pts.size) return;
      svg.classList.remove('grabbing');
      pinch = null;
      if (!moved) {
        const hitEl = downTarget?.closest?.('[data-kind]');
        this.hooks.pick?.(hitEl ? { kind: hitEl.dataset.kind, key: hitEl.dataset.key } : null);
        return;
      }
      const a = samples[0], b = samples.at(-1);
      if (b && a && b.t - a.t > 8 && e.timeStamp - b.t < 60) {
        const vx = (b.x - a.x) / (b.t - a.t), vy = (b.y - a.y) / (b.t - a.t);
        if (Math.hypot(vx, vy) > 0.08) {
          this.motion = decay(vx, vy, (ddx, ddy) => { this.cam.x += ddx; this.cam.y += ddy; this.place(); });
        }
      }
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.stopMotion();
      this.hooks.interact?.();
      const scale = e.deltaMode === 1 ? 0.05 : e.ctrlKey ? 0.011 : 0.0021;
      this.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * scale));
    }, { passive: false });
    svg.addEventListener('dblclick', (e) => { e.preventDefault(); this.zoomAt(e.clientX, e.clientY, 2, true); });
  }

  bindHover() {
    let cur = null;
    this.svg.addEventListener('pointermove', (e) => {
      if (this.svg.classList.contains('grabbing')) { if (cur) { cur = null; this.hooks.tip?.(null); } return; }
      const t = e.target.closest?.('[data-kind]');
      const key = t ? `${t.dataset.kind}:${t.dataset.key}` : null;
      if (key !== cur) { cur = key; this.hooks.tip?.(t ? { kind: t.dataset.kind, key: t.dataset.key } : null, e); }
      else if (t) this.hooks.tipMove?.(e);
    });
    this.svg.addEventListener('pointerleave', () => { cur = null; this.hooks.tip?.(null); });
  }
}

function boxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.wx); y0 = Math.min(y0, p.wy); x1 = Math.max(x1, p.wx); y1 = Math.max(y1, p.wy); }
  return { x0, y0, x1, y1 };
}
const rect = (x, y, w, h) => ({ x0: x, y0: y, x1: x + w, y1: y + h });
const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
