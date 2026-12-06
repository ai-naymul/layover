// Layover: replay the next hour of the Boston subway as the live feed predicted it, and watch the
// connections it breaks. Relate (WASM, in a worker) builds the graph and runs the queries; this file
// turns its answers into a map you can play, scrub, pan and question.
import { TransitMap, lineOf, FAMILIES, pillHTML } from './map.js';
import { buildTrips, trainAt } from './trains.js';
import { Timeline } from './timeline.js';
import { Board } from './board.js';
import { Search } from './search.js';
import { Sheet } from './sheet.js';
import { missedConnections } from './engine.js';
import { serviceMidnight, hm, day, listJoin } from './fmt.js';
import { tween, ease, lerp, reducedMotion } from './anim.js';

const $ = (s) => document.querySelector(s);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PLAY_SECONDS = 24;          // the hour plays in this many seconds

// ---------- Relate worker ----------
const worker = new Worker(new URL('./relate.worker.js', import.meta.url));
let seq = 0;
const pending = new Map();
worker.onmessage = (e) => {
  const { id, ok, result, error } = e.data;
  const p = pending.get(id);
  pending.delete(id);
  ok ? p.resolve(result) : p.reject(new Error(error));
};
const rpc = (type, payload) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  worker.postMessage({ id, type, payload });
});

// ---------- state ----------
const S = {
  mode: 'live', t: 0, t0: 0, t1: 0, playing: false, missed: [], firedN: -1,
  focus: null, flash: new Map(), blend: null, corridor: null, userMoved: false, mobile: false,
};
let map, trips, timeline, board, search, sheet, raf = 0, lastFrame = 0;

async function boot() {
  const data = await fetch('./demo.json').then((r) => r.json());
  S.t0 = +data.window;
  S.t = S.t0;
  const mid = serviceMidnight(S.t0);

  map = new TransitMap($('#map'), data, {
    tip: showTip, tipMove: moveTip, pick, moved: () => {},
    interact: () => { S.userMoved = true; },
  });
  trips = buildTrips(data, mid, (id) => map.stopStation.get(id));
  timeline = new Timeline($('#timeline'), { onSeek: seek, onToggle: togglePlay });
  board = new Board($('#rows'), { hover: focusOn, select: selectMissed });
  search = new Search($('#search'), data.chips, { run: (qvec) => rpc('hybrid', { qvec }), select: showCorridor });
  sheet = new Sheet($('#explore'), $('#exploreHead'), { detents: sheetDetents, onSettle: sheetSettled });

  buildLegend();
  bindChrome();
  layout(true);
  map.fitAll(false);
  map.reveal();
  $('#snapshot').textContent = `Replaying the MBTA feed captured ${day(S.t0)} at ${hm(S.t0)}, Boston time.`;
  render();

  // ---- the graph, built in this tab ----
  $('#engine').textContent = 'Building the graph in your browser…';
  const info = await rpc('build', data);
  const cas = await rpc('cascade');
  $('#engine').innerHTML = `Relate ${info.version} in this tab · ${info.stops} stops, ${info.transfers} transfers, ${info.trips} live trips · graph built in ${info.ms} ms, cascade query ${cas.ms} ms`;

  S.missed = missedConnections(cas.rows).map((m) => ({
    ...m, fireAt: m.ra, schArr: mid + m.sa, schDep: mid + m.sd,
    late: m.ra - (mid + m.sa), early: mid + m.sd - m.rd, spare: m.sd - m.sa - m.walk,
  }));
  S.t1 = Math.max(S.t0 + 3600, ...S.missed.map((m) => m.fireAt)) + 180;
  S.fireTimes = new Map();                 // feeder trip -> when it breaks a connection
  for (const m of S.missed) {
    if (!S.fireTimes.has(m.ta)) S.fireTimes.set(m.ta, []);
    S.fireTimes.get(m.ta).push(m.fireAt);
  }
  timeline.setRange(S.t0, S.t1, S.missed.map((m) => ({
    t: m.fireAt,
    label: `${lineOf(m.feeder).short} to ${lineOf(m.connect).short} at ${m.at}, ${hm(m.fireAt)}`,
    onPick: () => { setTab('missed'); board.openFor(m); },
  })));
  board.set(S.missed, { t0: S.t0 });
  $('#tabCount').textContent = S.missed.length;
  map.setBaseForced([...new Set(S.missed.flatMap((m) => [m.at, m.dest]))]);
  setMode('live', { initial: true });
  render();

  // ---- one orchestrated opening: the network lights up, the camera settles on downtown, play ----
  await wait(reducedMotion() ? 0 : 700);
  if (!S.userMoved) map.flyTo(focusCam(), true, 1500);
  await wait(reducedMotion() ? 0 : 1600);
  if (!S.userMoved && !reducedMotion()) play();
}

// the stations where connections break, plus the last stops of the late trains on their way in
function focusCam() {
  const names = new Set();
  for (const m of S.missed) {
    names.add(m.at); names.add(m.dest);
    const trip = trips.find((t) => t.id === m.ta);
    const i = trip?.ev.findIndex((e) => e.station === m.at) ?? -1;
    if (i > 0) trip.ev.slice(Math.max(0, i - 2), i).forEach((e) => names.add(e.station));
  }
  return map.camFor([...names], { pad: 40, maxZoom: 6, minSpan: 120 });
}

// ---------- time ----------
function play() {
  if (S.t >= S.t1 - 1) S.t = S.t0;
  S.flash.clear();
  S.playing = true;
  board.autoFollow = true;
  timeline.setPlaying(true, false);
  loop();
}
function pause() {
  S.playing = false;
  timeline.setPlaying(false, S.t >= S.t1 - 1);
}
function togglePlay() { S.playing ? pause() : play(); }

function seek(t, { end } = {}) {
  if (end) return;
  if (S.playing) pause();
  board.autoFollow = false;
  S.t = t;
  render();
}

function loop() {
  cancelAnimationFrame(raf);
  lastFrame = 0;
  const step = (now) => {
    const dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 0;
    lastFrame = now;
    if (S.playing) {
      S.t = Math.min(S.t1, S.t + (dt * (S.t1 - S.t0)) / PLAY_SECONDS);
      if (S.t >= S.t1) pause();
    }
    render(now);
    if (S.playing || S.blend) raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
}

// ---------- drawing a moment ----------
let prevT = 0;
function render(now = performance.now()) {
  const live = S.mode === 'live';
  const t = S.t;

  // connections that have broken by now (the list is sorted by when they break)
  let n = 0;
  if (live) while (n < S.missed.length && S.missed[n].fireAt <= t) n++;
  if (live && t > prevT && t - prevT < 240) {             // fire effects only when time runs forward
    for (const m of S.missed) {
      if (m.fireAt > prevT && m.fireAt <= t && S.playing) {
        map.fire(m.at);
        S.flash.set(m.tb, { kind: 'gone', from: m.fireAt, until: m.fireAt + 150 });     // about a second of playback
        S.flash.set(m.ta, { kind: 'arrive', from: m.fireAt, until: m.fireAt + 90 });
      }
    }
  }
  prevT = t;
  for (const [id, f] of S.flash) if (t > f.until || t < f.from - 5) S.flash.delete(id);
  if (n !== S.firedN || S.modeDirty) {
    const counts = new Map(), walks = [];
    for (const m of S.missed.slice(0, n)) {
      counts.set(m.at, (counts.get(m.at) ?? 0) + 1);
      if (m.dest !== m.at) walks.push({ key: `${m.at}>${m.dest}`, a: m.at, b: m.dest });
    }
    map.setMissed(counts, walks);
    S.firedN = n;
    S.modeDirty = false;
  }

  // trains
  const focusTrips = S.focus ? new Set([S.focus.ta, S.focus.tb]) : null;
  const b = S.blend ? Math.min(1, (now - S.blend.start) / S.blend.dur) : 1;
  const states = [];
  for (const trip of trips) {
    const p = trainAt(trip, t, live);
    if (!p) continue;
    const a = map.stations.get(p.from.station), c = map.stations.get(p.to.station);
    if (!a || !c) continue;
    let wx = lerp(a.wx, c.wx, p.p), wy = lerp(a.wy, c.wy, p.p);
    if (S.blend && b < 1 && S.blend.from.has(trip.id)) {
      const f = S.blend.from.get(trip.id), e = ease.inOut(b);
      wx = lerp(f.wx, wx, e); wy = lerp(f.wy, wy, e);
    }
    const fl = S.flash.get(trip.id);
    states.push({
      id: trip.id, route: trip.route, wx, wy, fade: p.fade,
      delay: live ? p.next.delay : 0,
      next: p.next.station, nextAt: live ? p.next.liveA : p.next.schA,
      // tag only the trains about to break a connection: the next 12 minutes of the story
      hot: focusTrips ? focusTrips.has(trip.id) : live && !!S.fireTimes?.get(trip.id)?.some((f) => f >= t - 20 && f - t <= 720),
      gone: live && fl?.kind === 'gone', arrive: live && fl?.kind === 'arrive',
    });
  }
  if (S.blend && b >= 1) S.blend = null;
  map.setTrains(states);
  S.trainStates = states;
  timeline.setTime(t, live);
  board.setTime(t);
}

// ---------- timetable vs live ----------
function setMode(mode, { initial } = {}) {
  if (mode === S.mode && !initial) return;
  const from = new Map((S.trainStates ?? []).map((s) => [s.id, { wx: s.wx, wy: s.wy }]));
  S.mode = mode;
  S.modeDirty = true;
  if (!initial && !reducedMotion()) S.blend = { from, start: performance.now(), dur: 700 };
  document.body.classList.toggle('sched', mode === 'sched');
  for (const b of $('#mode').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.mode === mode));
  $('#mode').dataset.mode = mode;
  board.setMode(mode);
  countTo(mode === 'live' ? S.missed.length : 0);
  $('#countLabel').textContent = mode === 'live' ? 'connections missed in the next hour' : 'connections missed on the timetable';
  $('#why').innerHTML = mode === 'live' ? whyLive() : S.missed.length
    ? `On the timetable, every one of these <b>${S.missed.length}</b> connections works, with time to spare for the walk. Only the live feed shows them breaking.`
    : '';
  if (!initial) { render(); loop(); }
}

function whyLive() {
  if (!S.missed.length) return 'The live feed shows no missed connections in this hour.';
  const byFeeder = new Map();
  for (const m of S.missed) {
    if (!byFeeder.has(m.feeder)) byFeeder.set(m.feeder, []);
    byFeeder.get(m.feeder).push(m);
  }
  const [top, ms] = [...byFeeder].sort((a, b) => b[1].length - a[1].length)[0];
  const lates = ms.map((m) => Math.round(m.late / 60)).filter((v) => v > 0);
  const lo = Math.min(...lates), hi = Math.max(...lates);
  const span = !lates.length ? 'running late' : lo === hi ? `running about ${hi} min late` : `running ${lo} to ${hi} min late`;
  const to = [...new Set(ms.map((m) => lineOf(m.connect).family))].map((f) => FAMILIES[f]?.name ?? f);
  const at = [...new Set(ms.map((m) => m.at))];
  const rest = S.missed.length - ms.length;
  return `${pillHTML(top, lineOf(top).name)} trains are ${span}. That breaks <b>${ms.length}</b> transfers to the ${listJoin(to)} at ${listJoin(at)}.`
    + (rest ? ` Late trains on other lines break <b>${rest}</b> more.` : '');
}

let countAnim;
function countTo(target) {
  const el = $('#count');
  const from = +el.textContent || 0;
  countAnim?.cancel();
  el.removeAttribute('aria-label');
  el.classList.toggle('calm', target === 0);
  if (reducedMotion()) { el.textContent = target; return; }
  countAnim = tween(650, (e) => { el.textContent = Math.round(lerp(from, target, e)); }, { ease: ease.out });
}

// ---------- focus and selection ----------
function focusOn(m) {
  S.focus = m;
  map.setFocus(m ? { stations: [m.at, m.dest] } : null);
  if (!S.playing) render();
}

function selectMissed(m) {
  if (!m) { S.flash.clear(); render(); return; }
  pause();
  board.autoFollow = false;
  S.t = m.fireAt + 25;                     // the moment just after you would arrive
  prevT = S.t;
  S.flash.clear();                         // mark only this connection's two trains
  S.flash.set(m.tb, { kind: 'gone', from: S.t - 30, until: Infinity });
  S.flash.set(m.ta, { kind: 'arrive', from: S.t - 30, until: Infinity });
  map.fire(m.at);
  S.userMoved = true;
  map.flyTo(map.camFor([m.at, m.dest], { maxZoom: 5, minSpan: 90 }), true, 900);
  render();
}

function showCorridor(r) {
  S.corridor = r;
  if (!r) { map.setCorridor(null); map.flyTo(focusCam(), true, 1000); return null; }
  map.setCorridor(r);
  const names = new Set([...r.stations, ...r.links.map(([s]) => s)]);
  map.flyTo(map.camFor([...names], { pad: 60, maxZoom: 3.4, minSpan: 60 }), true, 1100);
  S.userMoved = true;
  const overlap = S.missed.filter((m) => names.has(m.at) || names.has(m.dest)).length;
  return { overlap, total: S.missed.length };
}

function pick(hit) {
  if (!hit) return;
  if (hit.kind === 'marker' || hit.kind === 'station') {
    const m = S.missed.find((x) => x.at === hit.key && (S.mode !== 'live' || x.fireAt <= S.t)) ?? S.missed.find((x) => x.at === hit.key || x.dest === hit.key);
    if (m) { setTab('missed'); board.openFor(m); }
  } else if (hit.kind === 'train') {
    const m = S.missed.find((x) => x.ta === hit.key || x.tb === hit.key);
    if (m) { setTab('missed'); board.openFor(m); }
  }
}

// ---------- tooltip ----------
const tip = $('#tip');
function showTip(hit, e) {
  if (!hit) { tip.hidden = true; return; }
  let html = '';
  if (hit.kind === 'station' || hit.kind === 'marker') {
    const s = map.stations.get(hit.key);
    const fams = [...(s?.families ?? [])].map((f) => pillHTML(f)).join(' ');
    const n = S.mode === 'live' ? S.missed.slice(0, Math.max(0, S.firedN)).filter((m) => m.at === hit.key).length : 0;
    html = `<b>${hit.key}</b><span class="tip-lines">${fams}</span>${n ? `<span class="tip-alarm">${n} connection${n > 1 ? 's' : ''} missed here so far</span>` : ''}`;
  } else if (hit.kind === 'train') {
    const st = S.trainStates?.find((x) => x.id === hit.key);
    if (!st) return;
    const l = lineOf(st.route);
    const late = S.mode === 'live' ? (st.delay >= 60 ? `<span class="tip-late">${Math.round(st.delay / 60)} min late</span>` : '<span class="tip-ok">on time</span>') : '<span class="tip-muted">timetable</span>';
    html = `<b>${l.name} train</b>${late}<span class="tip-muted">Next: ${st.next} at ${hm(st.nextAt)}</span>`;
  }
  tip.innerHTML = html;
  tip.hidden = false;
  moveTip(e);
}
function moveTip(e) {
  if (!e || tip.hidden) return;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let x = e.clientX + 14, y = e.clientY + 16;
  if (x + w > innerWidth - 8) x = e.clientX - w - 14;
  if (y + h > innerHeight - 8) y = e.clientY - h - 14;
  tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

// ---------- chrome ----------
function setTab(which) {
  const missed = which === 'missed';
  $('#tabMissed').setAttribute('aria-selected', String(missed));
  $('#tabSearch').setAttribute('aria-selected', String(!missed));
  $('#paneMissed').hidden = !missed;
  $('#paneSearch').hidden = missed;
  $('#explore').dataset.tab = which;
  if (S.mobile && sheet.index === 2) sheet.snap(1);
}

function bindChrome() {
  $('#mode').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) setMode(b.dataset.mode);
  });
  $('#tabMissed').addEventListener('click', () => setTab('missed'));
  $('#tabSearch').addEventListener('click', () => setTab('search'));
  $('#mapctl').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    S.userMoved = true;
    if (b.dataset.z === 'in') map.zoomBy(1.6);
    else if (b.dataset.z === 'out') map.zoomBy(1 / 1.6);
    else map.fitAll(true);
  });
  addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, textarea, [role="slider"]')) return;
    if (e.key === ' ' && !e.target.closest?.('button, summary')) { e.preventDefault(); togglePlay(); }
    else if (e.key === '+' || e.key === '=') map.zoomBy(1.4);
    else if (e.key === '-') map.zoomBy(1 / 1.4);
    else if (e.key === 'Escape') { board.rows?.forEach((r, i) => { if (!r.more.hidden) board.toggle(i); }); }
  });
  let rt;
  addEventListener('resize', () => { cancelAnimationFrame(rt); rt = requestAnimationFrame(() => layout(false)); });
}

function buildLegend() {
  const lines = ['Red', 'Orange', 'Blue', 'Green', 'Mattapan'].map((f) =>
    `<li><i class="lk-line" style="background:${FAMILIES[f].color}"></i>${FAMILIES[f].short}</li>`).join('');
  $('#legend').innerHTML = `${lines}
    <li class="wide"><i class="lk-train"></i>Train, from live predictions</li>
    <li class="wide"><i class="lk-late"></i>Running 3+ min late</li>
    <li class="wide"><i class="lk-missed"></i>Missed connection</li>
    <li class="wide"><i class="lk-walk"></i>Walk between stations</li>
    <li class="wide"><i class="lk-corr"></i>Stations a searched alert touches</li>`;
}

// ---------- layout: desktop panels, or a phone-style bottom sheet ----------
function sheetDetents() {
  const h = $('#explore').offsetHeight, head = $('#exploreHead').offsetHeight;
  return [0, Math.max(0, h - innerHeight * 0.52), h - head];
}

// when the sheet settles higher or lower, keep what you were looking at centred in the map that is
// still visible, the way Apple Maps does
function sheetSettled() {
  if (!S.mobile || !map) return;
  const R = map.region, k = map.cam.k;
  const wx = (R.x + R.w / 2 - map.cam.x) / k, wy = (R.y + R.h / 2 - map.cam.y) / k;
  const top = $('#explore').getBoundingClientRect().top;
  const next = { ...R, h: Math.max(140, top - R.y - 8) };
  if (Math.abs(next.h - R.h) < 2) return;
  map.setRegion(next);
  map.obstacles = [$('#mapctl').getBoundingClientRect()];
  map.flyTo({ k, x: next.x + next.w / 2 - wx * k, y: next.y + next.h / 2 - wy * k }, true, 480);
}

function layout(initial) {
  const mobile = innerWidth < 1180;          // below this the map would get under ~460px between panels
  if (mobile !== S.mobile || initial) {
    S.mobile = mobile;
    document.body.classList.toggle('mobile', mobile);
    if (mobile) {
      $('#exploreHead').insertBefore($('#timeline'), $('#exploreHead .tabs'));
      $('#paneMissed').prepend($('#context'));
    } else {
      document.body.appendChild($('#timeline'));
      $('#side').insertBefore($('#context'), $('#legend'));
    }
    sheet.enable(mobile);
  }
  const vw = innerWidth, vh = innerHeight;
  let region;
  if (mobile) {
    const top = $('#side').getBoundingClientRect().bottom + 6;
    const head = $('#exploreHead').offsetHeight;
    region = { x: 8, y: top, w: vw - 16, h: Math.max(160, vh - head - top - 10) };
    $('#mapctl').style.bottom = `${head + 14}px`;
  } else {
    const side = $('#side').getBoundingClientRect(), ex = $('#explore').getBoundingClientRect();
    const tl = $('#timeline').getBoundingClientRect();
    region = { x: side.right + 10, y: 14, w: ex.left - side.right - 20, h: tl.top - 24 };
    $('#mapctl').style.bottom = '';
  }
  map.obstacles = [$('#mapctl').getBoundingClientRect()];
  const before = map.region, k0 = map.cam.k;
  const wcx = (before.x + before.w / 2 - map.cam.x) / k0, wcy = (before.y + before.h / 2 - map.cam.y) / k0;
  const fit0 = map.fitK;
  map.setRegion(region);
  if (!initial) {                                  // keep looking at the same place after a resize
    const k = k0 * (map.fitK / fit0);
    map.cam = { k, x: region.x + region.w / 2 - wcx * k, y: region.y + region.h / 2 - wcy * k };
    map.place();
  }
}

// ?debug exposes the controls, for deterministic screenshots and for recording the demo
if (new URLSearchParams(location.search).has('debug')) {
  window.__layover = { S, play, pause, setMode, seek: (t) => { pause(); S.t = t; render(); }, get map() { return map; }, get board() { return board; } };
}

boot().catch((err) => {
  console.error(err);
  $('#engine').textContent = `Could not start Relate: ${err.message}`;
  $('#why').textContent = 'Something went wrong while building the graph. Reload to try again.';
});
