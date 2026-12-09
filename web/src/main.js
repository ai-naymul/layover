// Layover: replay one hour of the MBTA as its live feed predicted it, and see which connections riders miss.
// Relate (WASM, in a worker) holds the graph and answers every question; this file turns its answers into a map you
// can play, scrub, pan and query. As the replay clock passes each recorded feed snapshot, the new predictions are
// written into the graph and Relate recounts, the way the forecast changed that day.
import { TransitMap, lineOf, FAMILIES, pillHTML } from './map.js';
import { buildTrips, setLive, trainAt } from './trains.js';
import { Timeline } from './timeline.js';
import { Board, key } from './board.js';
import { Search } from './search.js';
import { Sheet } from './sheet.js';
import { fetchLive } from './live.js';
import { hm, hms, day, mss, listJoin } from './fmt.js';
import { tween, ease, lerp, reducedMotion } from './anim.js';

const $ = (s) => document.querySelector(s);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PLAY_SECONDS = 40;              // the hour plays in this many seconds
const REPO = 'https://github.com/ai-naymul/layover';

// ---------- Relate worker ----------
const worker = new Worker(new URL('./relate.worker.js', import.meta.url), { type: 'module' });
let seq = 0;
const pending = new Map();
worker.onmessage = (e) => {
  const { id, ok, result, error } = e.data;
  const p = pending.get(id);
  pending.delete(id);
  ok ? p.resolve(result) : p.reject(new Error(error));
};
worker.onerror = (e) => fail(new Error(e.message || 'the Relate worker could not start'));
const rpc = (type, payload) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  worker.postMessage({ id, type, payload });
});

// ---------- state ----------
const S = {
  mode: 'live', t: 0, t0: 0, t1: 0, playing: false, snap: -1, applying: false,
  forecast: [], fc: [], history: [], upcoming: [], focus: null, flash: new Map(), blend: null, mobile: false, userMoved: false,
};
let data, map, trips, timeline, board, search, sheet, raf = 0, lastFrame = 0, queries = {};
let recorded, liveTimer, liveClock, liveController, liveGeneration = 0, lastFetch = 0;
let recordedFraming, recordedEngine;
const liveStatus = (text) => { $('#liveStatus').textContent = text; };
const xfersFrom = new Map();

async function boot() {
  data = await fetch('./demo.json').then((r) => r.json());
  S.t0 = S.t = data.meta.at;
  S.t1 = data.meta.at + 3600 + 120;
  for (const x of data.transfers) { if (!xfersFrom.has(x.a)) xfersFrom.set(x.a, []); xfersFrom.get(x.a).push(x); }

  map = new TransitMap($('#map'), data, { tip: showTip, tipMove: moveTip, pick, interact: () => { S.userMoved = true; } });
  trips = buildTrips(data, (id) => map.stopStation.get(id));
  setLive(trips, data.snapshots[0]);
  timeline = new Timeline($('#timeline'), { onSeek: seek, onToggle: togglePlay });
  timeline.setRange(S.t0, S.t1, []);
  board = new Board($('#rows'), { hover: focusOn, select: selectRow, hold: holdTrain, query: () => queries.missed });
  search = new Search($('#search'), data.chips, { run: runSearch, select: showCorridor });
  sheet = new Sheet($('#explore'), $('#exploreHead'), { detents: sheetDetents, onSettle: sheetSettled });
  bindDrawer();
  buildLegend();
  bindChrome();
  $('#key').querySelector('summary').addEventListener('click', () => { S.keyTouched = true; });
  layout(true);
  map.fitAll(false);
  map.reveal();
  $('#snapshot').textContent = `Recorded MBTA feed, ${day(S.t0)}. Replaying ${hm(S.t0)} to ${hm(S.t0 + 3600)} Boston time; `
    + `the predictions change every 10 minutes, as they did that day.`;
  render();

  $('#engine').textContent = 'Building the graph in your browser…';
  const info = await rpc('open', data);
  queries = await rpc('queries');
  search.setQuery(queries.hybrid);
  $('#engine').innerHTML = `<b>Relate ${info.version}</b> in this tab · ${info.storage === 'opfs'
    ? `saved in your browser, ${info.reopened ? `reopened from disk in ${info.ms} ms` : `built in ${info.ms} ms`}` : `in memory, built in ${info.ms} ms`}
    · ${info.lines} lines, ${info.stations} stations, ${info.stops} stops, ${info.trips} trains, ${info.transfers} transfers, ${info.alerts} alerts
    · <a href="${REPO}" target="_blank" rel="noopener">source</a> · <a href="${REPO}/blob/master/eval/RESULTS.md" target="_blank" rel="noopener">accuracy</a>`;
  fitKey();
  await applySnapshot(0);
  recordedFraming = $('#snapshot').textContent;
  recordedEngine = $('#engine').innerHTML;
  $('#mode [data-mode=now]').disabled = false;

  // one orchestrated opening: the network lights up, the camera settles where connections break, then play
  await wait(reducedMotion() ? 0 : 700);
  if (!S.userMoved) map.flyTo(focusCam(), true, 1500);
  await wait(reducedMotion() ? 0 : 1600);
  if (S.mode !== 'now') $('#timeline .play')?.classList.add('invite');
  if (S.mobile && sheet.index === 2) sheet.snap(1);    // on a phone, show the board as well as the map      // the judge starts the replay; nothing changes while they read
  precompute();
}

// every recorded forecast, once, so the history at any moment is the same however you got there
async function precompute() {
  for (let k = 0; k < data.snapshots.length; k++) {
    if (S.fc[k]) continue;
    const { result } = await rpc('forecast', k);
    S.fc[k] = result.map((r) => ({ ...enrich(r), snap: k }));
  }
  refresh();
}

// ---------- the feed, as it updated ----------
async function applySnapshot(k) {
  S.applying = true;
  try {
    const { result, ms } = await rpc('apply', k);
    S.fc[k] = result.map((r) => ({ ...enrich(r), snap: k }));
    if (S.mode === 'now') return;
    S.snap = k;
    S.queryMs = ms;
    S.forecast = S.fc[k];
    setLive(trips, data.snapshots[k]);
    map.setBaseForced([...new Set(S.forecast.flatMap((m) => [m.at, m.dest]))]);
    timeline.setRange(S.t0, S.t1, S.forecast.filter((m) => m.ra >= S.t0 && m.ra <= S.t1).map((m) => ({ t: m.ra, label: `${lineOf(m.feeder).short} to ${lineOf(m.connect).short} at ${m.at}, ${hm(m.ra)}`,
      onPick: () => { setTab('missed'); board.openFor(m); } })));
    refresh();
  } finally {
    S.applying = false;
  }
}

function snapshotFor(t) {
  let k = 0;
  data.snapshots.forEach((s, i) => { if (s.ts <= t) k = i; });
  return k;
}

// what really happened, from the recording: the every-route rule on observed times when we have them, else on
// each stop's last predicted time. The route shown is the one that decided it (the best one), and the outcome is
// only known once both trains have run.
function enrich(m) {
  const truth = (tk) => data.truth[tk];
  let observed = true, unknown = false, best = null;
  for (const x of data.transfers) {
    const A = truth(`${m.ta}|${x.a}`), B = truth(`${m.tb}|${x.b}`);
    if (!A || !B) continue;
    const useObs = A[2] != null && B[3] != null;
    if (!useObs) observed = false;
    const arr = useObs ? A[2] : A[0], dep = useObs ? B[3] : B[1];
    if (arr == null || dep == null) { unknown = true; continue; }
    const margin = dep - (arr + x.min_time);
    if (!best || margin > best.margin) best = { a: arr, d: dep, walk: x.min_time, margin, at: stationName(x.a), dest: stationName(x.b) };
  }
  const made = best && best.margin >= 0;
  return { ...m, final: best, resolveAt: best ? Math.max(best.a, best.d) : null,
    outcome: made ? 'false alarm' : unknown || !best ? 'unknown' : 'came true',
    truthSource: observed && data.meta.observed_truth ? 'observed from vehicle positions' : "the feed's final prediction for both trains" };
}

const stationById = new Map(), stationOfStop = new Map();
function stationName(stop) {
  if (!stationById.size) { for (const st of data.stations) stationById.set(st.id, st.name); for (const sp of data.stops) stationOfStop.set(sp.id, sp.station); }
  return stationById.get(stationOfStop.get(stop)) ?? stop;
}

// what had happened by time t: each connection from the last forecast issued before its moment
function history(t) {
  const out = [];
  data.snapshots.forEach((snap, j) => {
    if (snap.ts > t || !S.fc[j]) return;
    const end = data.snapshots[j + 1]?.ts ?? Infinity;
    for (const m of S.fc[j]) if (m.ra >= snap.ts && m.ra < end && m.ra <= t) out.push(m.resolveAt && t < m.resolveAt ? { ...m, outcome: 'pending' } : m);
  });
  return out.sort((a, b) => a.ra - b.ra);
}

function refresh() {
  const t = S.t;
  const upcoming = S.forecast.filter((m) => m.ra > t && m.ra <= S.t1);      // inside the recording, not after it
  if (S.mode === 'now') {
    for (const m of S.forecast) if (m.ra <= t) S.watched.set(key(m), { ...m, outcome: 'not known yet' });
  }
  const happened = S.mode === 'now' ? [...S.watched.values()].sort((a, b) => a.ra - b.ra) : history(t);
  S.upcoming = upcoming;
  S.history = happened;
  board.render({ t, mode: S.mode, upcoming, happened, noTrains: S.mode === 'now' && !S.liveStats?.trips });
  headline(upcoming, happened);
  const counts = new Map();
  for (const m of happened) {
    if (m.outcome === 'false alarm' || m.outcome === 'pending') continue;
    const st = map.stopStation.get(m.stop_a);
    counts.set(st, (counts.get(st) ?? 0) + 1);
  }
  map.setMissed(S.mode === 'live' ? counts : new Map(), []);
}

function headline(upcoming, happened) {
  if (S.mode === 'now') {
    const noTrains = !S.liveStats?.trips;
    if (noTrains) { countAnim?.cancel(); $('#count').textContent = ''; }
    else countTo(upcoming.filter((m) => m.rd - S.t <= 1200).length);
    $('#countLabel').innerHTML = `${noTrains ? 'No trains are running in the current MBTA predictions' : 'missed in the next 20 minutes'}<span>transfers between two trains, as the MBTA predicts them now (updated ${hms(S.updated)})</span>`;
    $('#why').textContent = noTrains ? 'The MBTA has no current train predictions for this network. Live now will check again in 30 seconds.' : 'These are current predictions. Outcomes are not known yet. Open a row to see the next chance and try holding a train.';
    fitKey();
    return;
  }
  const live = S.mode === 'live';
  const soon = upcoming.filter((m) => m.rd - S.t <= 1200);
  countTo(live ? soon.length : 0);
  $('#countLabel').innerHTML = live ? `missed in the next 20 minutes<span>transfers between two trains, as the ${hm(data.snapshots[Math.max(0, S.snap)].ts)} feed predicted them</span>`
    : 'missed on the timetable<span>none, by definition: the timetable allows every one of these transfers</span>';
  if (!live) {
    $('#why').innerHTML = `On the timetable every one of these connections works, with time for the walk. Only the recorded predictions show them breaking.`;
    return;
  }
  const all = [...happened, ...upcoming].filter((m) => m.next);
  const worst = all.sort((a, b) => (b.next.dep - b.rd) - (a.next.dep - a.rd))[0];
  const late = new Map();
  for (const m of [...happened, ...upcoming]) late.set(m.feeder, Math.max(late.get(m.feeder) ?? 0, m.ra - m.sa));
  const lines = [...late].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([r, s]) => `${pillHTML(r, lineOf(r).name)} up to ${Math.round(s / 60)} min late`);
  const right = happened.filter((m) => m.outcome === 'came true').length, wrong = happened.filter((m) => m.outcome === 'false alarm').length;
  const pending = happened.filter((m) => m.outcome === 'pending').length;
  $('#why').innerHTML = (lines.length ? `Trains running late: ${listJoin(lines)}. ` : '')
    + (worst ? `The costliest: ${pillHTML(worst.feeder)} to ${pillHTML(worst.connect)} at ${worst.at}, where the next chance is <b>${Math.round((worst.next.dep - worst.rd) / 60)} minutes</b> later. ` : '')
    + (happened.length ? `So far <b>${happened.length}</b> have happened: ${right} came true, ${wrong} ${wrong === 1 ? 'was a false alarm' : 'were false alarms'}${pending ? `, ${pending} still to be decided` : ''}.` : '');
  fitKey();
}

let countAnim;
function countTo(target) {
  const el = $('#count');
  const from = +el.textContent || 0;
  if (from === target && el.dataset.set) return;
  el.dataset.set = '1';
  countAnim?.cancel();
  el.removeAttribute('aria-label');
  el.classList.toggle('calm', target === 0);
  if (reducedMotion()) { el.textContent = target; return; }
  countAnim = tween(500, (e) => { el.textContent = Math.round(lerp(from, target, e)); }, { ease: ease.out });
}

function focusCam() {
  const ids = new Set();
  for (const m of S.forecast) { ids.add(map.stopStation.get(m.stop_a)); ids.add(map.stopStation.get(m.stop_b)); }
  const dtx = [...map.stations.values()].find((s) => s.name === 'Downtown Crossing');
  if (dtx) ids.add(dtx.id);
  return map.camFor([...ids].filter(Boolean), { pad: 40, maxZoom: 5, minSpan: 140 });
}

// ---------- time ----------
function play() {
  if (S.mode === 'now') return;
  if (S.t >= S.t1 - 1) S.t = S.t0;
  $('#timeline .play')?.classList.remove('invite');
  S.flash.clear();
  S.playing = true;
  timeline.setPlaying(true, false);
  loop();
}
function pause() { S.playing = false; timeline.setPlaying(false, S.t >= S.t1 - 1); }
function togglePlay() { S.playing ? pause() : play(); }
function seek(t, { end } = {}) {
  if (S.mode === 'now') return;
  if (end) return;
  if (S.playing) pause();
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

let prevT = 0, lastBoard = 0;
function render(now = performance.now()) {
  const live = S.mode !== 'sched';
  const t = S.t;
  const k = snapshotFor(t);
  if (S.mode !== 'now' && k !== S.snap && !S.applying && S.snap >= 0) applySnapshot(k);
  if (live && S.playing && t > prevT) {
    for (const m of S.forecast) {
      if (m.ra > prevT && m.ra <= t) {
        map.fire(map.stopStation.get(m.stop_a));
        S.flash.set(m.tb, { kind: 'gone', from: m.ra, until: m.ra + 150 });
        S.flash.set(m.ta, { kind: 'arrive', from: m.ra, until: m.ra + 90 });
      }
    }
  }
  prevT = t;
  for (const [id, f] of S.flash) if (t > f.until || t < f.from - 5) S.flash.delete(id);
  if (now - lastBoard > 250 || !S.playing) { lastBoard = now; if (S.snap >= 0) refresh(); }

  const soon = new Set(live ? S.forecast.filter((m) => m.ra >= t - 20 && m.ra - t <= 720).map((m) => m.ta) : []);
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
      id: trip.id, route: trip.line, wx, wy, fade: p.fade, added: trip.added,
      delay: live ? p.next.delay ?? 0 : 0, next: p.next.station, nextAt: live ? p.next.liveA : p.next.schA,
      hot: focusTrips ? focusTrips.has(trip.id) : soon.has(trip.id),
      gone: live && fl?.kind === 'gone', arrive: live && fl?.kind === 'arrive',
    });
  }
  if (S.blend && b >= 1) S.blend = null;
  map.setTrains(states);
  S.trainStates = states;
  timeline.setTime(t, live);
}

// ---------- timetable vs recorded ----------
function setMode(mode) {
  if (mode === 'now') { startLive(); return; }
  stopLive();
  if (S.mode === 'now') {
    Object.assign(S, recorded.state);
    trips = recorded.trips;
    $('#snapshot').textContent = recordedFraming;
    $('#engine').innerHTML = recordedEngine;
    timeline.setRealtime(false);
    search.setLiveMode(false, queries.hybrid);
    setForecastRange();
    map.setBaseForced([...new Set(S.forecast.flatMap((m) => [m.at, m.dest]))]);
    S.focus = null;
    S.flash.clear();
    map.setFocus(null);
    board.open = null;
  }
  if (mode === S.mode) { modeChrome(mode); refresh(); render(); return; }
  const from = new Map((S.trainStates ?? []).map((s) => [s.id, { wx: s.wx, wy: s.wy }]));
  S.mode = mode;
  if (!reducedMotion()) S.blend = { from, start: performance.now(), dur: 700 };
  modeChrome(mode);
  refresh();
  render();
  loop();
}

function modeChrome(mode) {
  document.body.classList.toggle('sched', mode === 'sched');
  for (const b of $('#mode').querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.mode === mode));
  $('#mode').dataset.mode = mode;
}

// Live polling has its own clock and graph. A generation prevents late responses from changing another mode.
function stopLive() {
  liveStatus('');
  liveGeneration++;
  clearTimeout(liveTimer);
  clearInterval(liveClock);
  liveController?.abort();
  S.liveRequested = false;
  $('#mode [data-mode=now]').removeAttribute('aria-busy');
}

function setForecastRange() {
  timeline.setRange(S.t0, S.t1, S.forecast.filter((m) => m.ra >= S.t0 && m.ra <= S.t1).map((m) => ({
    t: m.ra, label: `${lineOf(m.feeder).short} to ${lineOf(m.connect).short} at ${m.at}, ${hm(m.ra)}`,
    onPick: () => { setTab('missed'); board.openFor(m); },
  })));
}

function liveTick() {
  if (S.mode !== 'now') return;
  S.t = S.t0 = Date.now() / 1000;
  S.t1 = S.t0 + 3600;
  setForecastRange();
  render();
}

async function startLive() {
  if (S.mode === 'now' || S.liveRequested) return;
  pause();
  S.liveRequested = true;
  setTab('missed');
  $('#paneMissed').scrollTop = 0;
  S.watched = new Map();
  const generation = ++liveGeneration;
  $('#mode [data-mode=now]').setAttribute('aria-busy', 'true');
  liveStatus('Fetching current MBTA predictions. The recorded hour stays available while they load.');
  await updateLive(generation);
}

async function updateLive(generation) {
  if (document.hidden || generation !== liveGeneration) return;
  const delay = Math.max(0, 30000 - (Date.now() - lastFetch));
  if (delay) {
    if (S.mode !== 'now') liveStatus('Waiting for the next MBTA update to keep requests at least 30 seconds apart.');
    liveTimer = setTimeout(() => updateLive(generation), delay);
    return;
  }
  lastFetch = Date.now();
  liveController = new AbortController();
  const timeout = setTimeout(() => liveController?.abort(), 20000);
  try {
    const payload = await fetchLive(data, { signal: liveController.signal });
    if (generation !== liveGeneration || document.hidden) return;
    const { result, stats, ms } = await rpc('live', payload);
    if (generation !== liveGeneration || document.hidden) return;
    if (S.mode !== 'now') {
      recorded = { state: { t: S.t, t0: S.t0, t1: S.t1, snap: S.snap, forecast: S.forecast, queryMs: S.queryMs }, trips };
      S.mode = 'now';
      S.forecast = [];
      S.focus = null;
      S.flash.clear();
      S.blend = null;
      map.setFocus(null);
      board.open = null;
      search.setLiveMode(true, queries.words);
      timeline.setRealtime(true);
      modeChrome('now');
    }
    S.t = Date.now() / 1000;
    refresh(); // retain rows whose moment passed before replacing the forecast
    S.forecast = result.filter((m) => m.ra >= payload.snapshots[0].ts).map((m) => ({ ...m, outcome: 'not known yet', liveAt: payload.snapshots[0].ts }));
    S.updated = payload.snapshots[0].ts;
    S.liveStats = stats;
    S.queryMs = ms;
    trips = buildTrips(payload, (id) => map.stopStation.get(id));
    setLive(trips, payload.snapshots[0]);
    map.setBaseForced([...new Set(S.forecast.flatMap((m) => [m.at, m.dest]))]);
    $('#snapshot').textContent = 'Live MBTA predictions from api-v3.mbta.com, fetched every 30 seconds. Outcomes are not known until the trains run; accuracy is measured on the recorded hours.';
    $('#engine').textContent = `Relate ${stats.version} in memory, rebuilt in ${ms} ms. ${stats.trips} trains, ${stats.alerts} alerts. ${payload.stats.mappedStops} platform stops mapped, ${payload.stats.droppedStops} unknown stops dropped.`;
    liveStatus('');
    $('#mode [data-mode=now]').removeAttribute('aria-busy');
    liveTick();
    clearInterval(liveClock);
    liveClock = setInterval(liveTick, 1000);
    liveTimer = setTimeout(() => updateLive(generation), Math.max(0, 30000 - (Date.now() - lastFetch)));
    layout(false);
  } catch (err) {
    if (generation !== liveGeneration || document.hidden) return;
    setMode('live');
    setTab('missed');
    $('#paneMissed').scrollTop = 0;
    liveStatus(`Live now could not load. ${err.name === 'AbortError' ? 'The MBTA request timed out.' : err.message || 'Check your internet connection.'} Showing the recorded hour. Try Live now again when your connection is available.`);
  } finally {
    clearTimeout(timeout);
  }
}

// ---------- focus, selection, what-if ----------
function focusOn(m) {
  S.focus = m;
  map.setFocus(m ? { stations: [map.stopStation.get(m.stop_a), map.stopStation.get(m.stop_b)] } : null);
  if (!S.playing) render();
}

function selectRow(m) {
  if (!m) { S.flash.clear(); render(); return; }
  pause();
  if (S.mode !== 'now') S.t = Math.max(S.t, m.ra + 25);
  prevT = S.t;
  S.flash.clear();
  S.flash.set(m.tb, { kind: 'gone', from: S.t - 30, until: Infinity });
  S.flash.set(m.ta, { kind: 'arrive', from: S.t - 30, until: Infinity });
  map.fire(map.stopStation.get(m.stop_a));
  S.userMoved = true;
  map.flyTo(map.camFor([map.stopStation.get(m.stop_a), map.stopStation.get(m.stop_b)], { maxZoom: 5, minSpan: 150 }), true, 900);
  render();
}

async function holdTrain(m, secs) {
  const { result, ms } = await rpc(S.mode === 'now' ? 'live-hold' : 'hold', { tb: m.tb, seq: m.seq_b, secs, liveAt: m.liveAt, snap: m.snap ?? S.snap });
  return { ...result, ms };
}

async function runSearch({ qvec, text }) {
  const t = Math.round(S.t);
  const { result, ms } = await rpc(S.mode === 'now' ? 'live-words' : qvec ? 'hybrid' : 'words', { qvec, text, t });
  return { result, ms, t: S.t };
}

function showCorridor(r) {
  if (!r) { map.setCorridor(null); return null; }
  const stations = [...new Set(r.stops.map((s) => map.stopStation.get(s)).filter(Boolean))];
  const links = r.links.map(([s, l]) => [map.stopStation.get(s), l]).filter(([s]) => s);
  map.setCorridor({ stations, links });
  map.flyTo(map.camFor([...stations, ...links.map(([s]) => s)], { pad: 60, maxZoom: 4, minSpan: 60 }), true, 1100);
  S.userMoved = true;
  return { stationName: (stop) => map.stations.get(map.stopStation.get(stop))?.name ?? stop };
}

function pick(hit) {
  if (!hit) return;
  const rows = [...S.upcoming, ...S.history];
  const m = hit.kind === 'train' ? rows.find((x) => x.ta === hit.key || x.tb === hit.key)
    : rows.find((x) => map.stopStation.get(x.stop_a) === hit.key || map.stopStation.get(x.stop_b) === hit.key);
  if (m) { setTab('missed'); board.openFor(m); }
}

// ---------- query drawer: read-only Cypher against the graph in this tab ----------
const STARTERS = [
  ['Missed connections right now', () => queries.missed],
  ['Transfers at Downtown Crossing', () => `MATCH (st:Station
  {name: 'Downtown Crossing'})
MATCH (st)<-[:AT]-(s:Stop)
      -[x:TRANSFER]->(s2:Stop)
MATCH (s2)-[:AT]->(st2:Station)
MATCH (s)-[:ON_LINE]->(l1:Line),
      (s2)-[:ON_LINE]->(l2:Line)
WHERE l1 <> l2
RETURN DISTINCT l1.name AS from_line,
  l2.name AS to_line, st2.name AS at,
  x.min_time AS walk_seconds
ORDER BY walk_seconds`],
  ['Trains running 5+ min late', () => `MATCH (t:Trip)-[e:STOPS_AT]->(s:Stop),
      (t)-[:ON]->(l:Line)
WHERE e.ra IS NOT NULL AND e.sa IS NOT NULL
  AND e.ra - e.sa >= 300
RETURN l.name AS line, t.headsign AS to,
  max(e.ra - e.sa) / 60 AS minutes_late
ORDER BY minutes_late DESC LIMIT 20`],
  ['Stations where lines meet', () => `MATCH (st:Station)<-[:AT]-(:Stop)
      -[:ON_LINE]->(l:Line)
WITH st, collect(DISTINCT l.name) AS lines
WHERE size(lines) > 1
RETURN st.name AS station, lines
ORDER BY size(lines) DESC`],
];

function bindDrawer() {
  const box = $('#cypher'), out = $('#cypherOut');
  $('#starters').innerHTML = STARTERS.map(([label], i) => `<button type="button" class="chip" data-i="${i}">${label}</button>`).join('');
  $('#starters').addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    box.value = STARTERS[+b.dataset.i][1]();
    run();
  });
  const run = async () => {
    out.innerHTML = '<p class="meta">Running in Relate…</p>';
    try {
      const { result, ms } = await rpc('read', box.value);
      const cols = result.length ? Object.keys(result[0]) : [];
      const cell = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
      out.innerHTML = `<p class="meta">${result.length} row${result.length === 1 ? '' : 's'} in ${ms} ms${result.length > 50 ? ', first 50 shown' : ''}.</p>`
        + (cols.length ? `<div class="tablewrap"><table><thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${result.slice(0, 50)
          .map((r) => `<tr>${cols.map((c) => `<td>${cell(r[c]).replace(/[&<>]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[x]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '');
      const names = new Set(result.flatMap((r) => Object.values(r)).filter((v) => typeof v === 'string'));
      const hit = [...map.stations.values()].filter((s) => names.has(s.name) || names.has(s.id)).map((s) => s.id);
      map.setCorridor(hit.length ? { stations: hit, links: [] } : null);
    } catch (err) {
      out.innerHTML = `<p class="err">${String(err.message).split('\n')[0]}</p>`;
    }
  };
  $('#cypherRun').addEventListener('click', run);
  box.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') run(); });
}

// ---------- tooltip ----------
const tip = $('#tip');
function showTip(hit, e) {
  if (!hit) { tip.hidden = true; return; }
  let html = '';
  if (hit.kind === 'station' || hit.kind === 'marker') {
    const s = map.stations.get(hit.key);
    const fams = [...new Set((s?.lines ?? []).map((r) => lineOf(r).family))].map((f) => pillHTML(f)).join(' ');
    const n = S.history.filter((m) => map.stopStation.get(m.stop_a) === hit.key && m.outcome === 'came true').length;
    html = `<b>${s?.name ?? hit.key}</b><span class="tip-lines">${fams}</span>${n ? `<span class="tip-alarm">${n} missed connection${n > 1 ? 's' : ''} so far</span>` : ''}`;
  } else if (hit.kind === 'train') {
    const st = S.trainStates?.find((x) => x.id === hit.key);
    if (!st) return;
    const l = lineOf(st.route);
    const nextName = map.stations.get(st.next)?.name ?? '';
    const state = st.added ? '<span class="tip-muted">from live times only: not in the timetable, so not in the missed-connection rule</span>'
      : S.mode !== 'sched' ? (st.delay >= 60 ? `<span class="tip-late">${Math.round(st.delay / 60)} min late</span>` : '<span class="tip-ok">on time</span>')
        : '<span class="tip-muted">timetable</span>';
    html = `<b>${l.name} train</b>${state}${nextName && st.nextAt ? `<span class="tip-muted">Next: ${nextName} at ${hm(st.nextAt)}</span>` : ''}`;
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
  for (const [t, pane] of [['missed', '#paneMissed'], ['search', '#paneSearch'], ['query', '#paneQuery']]) {
    $(`#tab${t[0].toUpperCase()}${t.slice(1)}`).setAttribute('aria-selected', String(t === which));
    $(pane).hidden = t !== which;
  }
  $('#explore').dataset.tab = which;
  if (S.mobile && sheet.index === 2) sheet.snap(1);
}

function bindChrome() {
  $('#mode').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setMode(b.dataset.mode); });
  $('#tabMissed').addEventListener('click', () => setTab('missed'));
  $('#tabSearch').addEventListener('click', () => setTab('search'));
  $('#tabQuery').addEventListener('click', () => setTab('query'));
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
  });
  document.addEventListener('visibilitychange', () => {
    if (!S.liveRequested && S.mode !== 'now') return;
    clearTimeout(liveTimer);
    liveController?.abort();
    if (document.hidden) {
      liveGeneration++;
      clearInterval(liveClock);
    } else {
      if (S.mode === 'now') { liveTick(); liveClock = setInterval(liveTick, 1000); }
      updateLive(++liveGeneration);
    }
  });
  let rt;
  addEventListener('resize', () => { cancelAnimationFrame(rt); rt = requestAnimationFrame(() => layout(false)); });
}

function buildLegend() {
  const fams = [...new Set(Object.keys(data.lines).map((r) => lineOf(r).family))];
  $('#legend').innerHTML = fams.map((f) => `<li><i class="lk-line" style="background:${FAMILIES[f]?.color ?? lineOf(f).color}"></i>${FAMILIES[f]?.short ?? f}</li>`).join('')
    + `<li class="wide"><i class="lk-train"></i>Train, placed by its predicted stop times</li>
       <li class="wide"><i class="lk-late"></i>Running 3+ min late</li>
       <li class="wide"><i class="lk-missed"></i>Missed connections so far</li>
       <li class="wide"><i class="lk-corr"></i>Named by a search or query</li>
       <li class="wide"><i class="lk-spill"></i>Other lines reached by transfer</li>
       <li class="wide note">Trains without timetable times are shown from predictions only and are not included in the missed-connection rule.</li>`;
}

// the map key folds away when the panel cannot hold it whole (unless the reader opened or closed it)
function fitKey() {
  const key = $('#key'), side = $('#side');
  if (S.mobile || S.keyTouched || !key.open) return;
  if (side.scrollHeight > side.clientHeight + 1) key.open = false;
}

// ---------- layout: desktop panels, or a phone-style bottom sheet ----------
function sheetDetents() {
  const h = $('#explore').offsetHeight, head = $('#exploreHead').offsetHeight;
  return [0, Math.max(0, h - innerHeight * 0.52), h - head];
}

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
  const mobile = innerWidth < 1180;
  if (mobile !== S.mobile || initial) {
    S.mobile = mobile;
    document.body.classList.toggle('mobile', mobile);
    if (mobile) {
      $('#exploreHead').insertBefore($('#timeline'), $('#exploreHead .tabs'));
      $('#paneMissed').prepend($('#context'));
    } else {
      document.body.appendChild($('#timeline'));
      $('#side').insertBefore($('#context'), $('#key'));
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
  if (!mobile && !S.keyTouched) { $('#key').open = true; fitKey(); }
  map.obstacles = [$('#mapctl').getBoundingClientRect()];
  const before = map.region, k0 = map.cam.k;
  const wcx = (before.x + before.w / 2 - map.cam.x) / k0, wcy = (before.y + before.h / 2 - map.cam.y) / k0;
  const fit0 = map.fitK;
  map.setRegion(region);
  if (!initial) {
    const k = k0 * (map.fitK / fit0);
    map.cam = { k, x: region.x + region.w / 2 - wcx * k, y: region.y + region.h / 2 - wcy * k };
    map.place();
  }
}

function fail(err) {
  console.error(err);
  $('#engine').textContent = `Relate could not start in this browser: ${err.message}`;
  $('#why').textContent = 'The graph could not be built. Try a current Chrome, Edge, Firefox or Safari, or run it locally with `make web`.';
}

// ?debug exposes the controls, for deterministic screenshots and for recording the demo
if (new URLSearchParams(location.search).has('debug')) {
  window.__layover = { S, play, pause, setMode, seek: (t) => { pause(); S.t = t; render(); }, get map() { return map; }, get board() { return board; }, rpc };
}

boot().catch(fail);
