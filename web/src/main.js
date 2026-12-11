import bootstrapURL from 'virtual:layover-bootstrap';
// self-hosted type: Space Grotesk for headings, Geist for text, Geist Mono for times and counts
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/600.css';
import '@fontsource/space-grotesk/700.css';
import '@fontsource/geist-sans/400.css';
import '@fontsource/geist-sans/500.css';
import '@fontsource/geist-sans/600.css';
import '@fontsource/geist-mono/400.css';
import '@fontsource/geist-mono/500.css';
import { workerClient } from './worker-client.js';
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
import { STARTERS } from './starters.js';
import { headlineCounts, nextTwenty, alreadyLost, warningHistory, costliest, liveService, outcomeCounts, runningLate, waitMin, riskSeries } from './presentation.js';
import { ICON } from './icons.js';
import { fetchLive, createLiveCache } from './live.js';
import { hm, hms, day, dur, listJoin } from './fmt.js';
import { tween, ease, lerp, reducedMotion } from './anim.js';

const $ = (s) => document.querySelector(s);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PLAY_SECONDS = 60;              // the hour and its 30-minute outcome review play in this many seconds
const REPO = 'https://github.com/ai-naymul/layover';

// ---------- Relate worker ----------
const worker = new Worker(new URL('./relate.worker.js', import.meta.url), { type: 'module' });
const rpc = workerClient(worker);
worker.onerror = (e) => fail(new Error(e.message || 'the Relate worker could not start'));

// ---------- state ----------
const S = {
  mode: 'live', t: 0, t0: 0, t1: 0, playing: false, snap: -1, applying: false,
  forecast: [], fc: [], history: [], upcoming: [], focus: null, flash: new Map(), blend: null, mobile: false, userMoved: false,
};
let data, map, trips, timeline, board, search, sheet, raf = 0, lastFrame = 0, queries = {};
let recorded, liveTimer, liveClock, liveController, liveGeneration = 0;
let recordedFraming, recordedEngine, recordedFoot;
const liveCache = createLiveCache();
const liveStatus = (text) => { $('#liveStatus').textContent = text; };
const xfersFrom = new Map();

async function boot() {
  const [payload, bootstrap] = await Promise.all([
    fetch(bootstrapURL.payload).then((r) => r.json()), fetch(bootstrapURL.first).then((r) => r.json()),
  ]);
  data = payload;
  S.t0 = S.t = data.meta.at;
  // The last forecast is at the end of the hour; the replay runs on 30 minutes so its warnings can resolve.
  S.t1 = data.meta.at + 3600 + 1800;
  for (const x of data.transfers) { if (!xfersFrom.has(x.a)) xfersFrom.set(x.a, []); xfersFrom.get(x.a).push(x); }

  map = new TransitMap($('#map'), data, { tip: showTip, tipMove: moveTip, pick, interact: () => { S.userMoved = true; } });
  // Later timetable-only trains belong in the graph for next chances, not on the recorded train map.
  trips = buildTrips({ ...data, trips: data.trips.filter((t) => !t.timetable_only) }, (id) => map.stopStation.get(id));
  setLive(trips, data.snapshots[0]);
  timeline = new Timeline($('#timeline'), { onSeek: seek, onToggle: togglePlay });
  $('#timeline').insertAdjacentHTML('beforeend', '<p class="play-hint" id="playHint" hidden>Press play to watch the morning unfold</p>');
  timeline.setRange(S.t0, S.t1, []);
  board = new Board($('#rows'), { hover: focusOn, select: selectRow, hold: holdTrain, detail: showDetail, openQuery,
    transferAlerts: (m) => rpc(m.liveAt != null ? 'live-transfer-alerts' : 'transfer-alerts', { m: { stop_a: m.stop_a, stop_b: m.stop_b }, t: m.liveAt ?? data.snapshots[Math.max(0, m.snap ?? S.snap)].ts }),
    query: () => queries.missed, pathQuery: () => queries.path,
    path: matchedPath, matched: showMatchedPath }, $('#detail'));
  search = new Search($('#search'), data.chips, { run: runSearch, select: showCorridor, capturedAt: data.meta?.alerts_snapshot });
  sheet = new Sheet($('#explore'), $('#exploreHead'), { detents: sheetDetents, onSettle: sheetSettled });
  bindDrawer();
  buildLegend();
  bindChrome();
  layout(true);
  map.fitAll(false);
  map.reveal();
  $('#snapshot').textContent = `Recorded MBTA feed, ${day(S.t0)}. Replaying ${hm(S.t0)} to ${hm(S.t0 + 3600)} Boston time; `
    + `the feed updated every 30 seconds. This replay applies one snapshot every 10 minutes, then runs on to `
    + `${hm(S.t1)} with no new forecast so the last warnings can resolve.`;
  // The first forecast is generated by the same WASM engine at build time. It lets
  // the map and exact first count paint while this tab opens its writable graph.
  S.fc[0] = bootstrap.result.map((r) => ({ ...r, snap: 0 }));
  S.snap = 0; S.forecast = S.fc[0]; S.excluded = bootstrap.omitted;
  map.setBaseForced([...new Set(S.forecast.flatMap((m) => [m.at, m.dest]))]);
  render();
  performance.mark('layover-first-count');

  $('#engine').textContent = 'Building the graph in your browser…';
  const info = await rpc('open', { data, bootstrap, plansURL: new URL(bootstrapURL.plans, location.href).href });
  queries = await rpc('queries');
  search.setQuery(queries.hybrid);
  $('#footLine').textContent = `Recorded MBTA feed, ${day(S.t0)} · Relate ${info.version} in this tab`;
  S.relateVersion = info.version; S.buildMs = info.ms;
  $('#engine').innerHTML = `<b>Relate ${info.version}</b> in this tab · ${info.storage === 'opfs'
    ? `saved in your browser, ${info.reopened ? `reopened from disk in ${info.ms} ms` : `built in ${info.ms} ms`}` : `in memory, built in ${info.ms} ms`}
    (planned connections from the same Relate query, run at build time)
    · ${info.lines} lines, ${info.stations} stations, ${info.stops} stops, ${info.trips} trains, ${info.transfers} transfers, ${info.alerts} alerts
    · <a href="${REPO}" target="_blank" rel="noopener">source</a> · <a href="${REPO}/blob/master/eval/POLICY.md" target="_blank" rel="noopener">accuracy</a>`;
  fitKey();
  await applySnapshot(snapshotFor(S.t));
  recordedFraming = $('#snapshot').textContent;
  recordedEngine = $('#engine').innerHTML;
  recordedFoot = $('#footLine').textContent;
  $('#mode [data-mode=now]').disabled = false;

  // one orchestrated opening: the network lights up, the camera settles where connections break, then play
  await wait(reducedMotion() ? 0 : 700);
  if (!S.userMoved && S.mode !== 'now') map.flyTo(focusCam(), true, 1500);
  await wait(reducedMotion() ? 0 : 1600);
  if (S.mode !== 'now') { $('#timeline .play')?.classList.add('invite'); $('#playHint').hidden = S.mobile; }
  if (S.mobile && sheet.index === 2) sheet.snap(1);    // on a phone, show the board as well as the map      // the judge starts the replay; nothing changes while they read
  precompute().catch(fail);
  deepLink().catch(fail);
}

// ?at=9:01 seeks the replay to that Boston time; &open=costliest opens the costliest warning then in view.
async function deepLink() {
  const params = new URLSearchParams(location.search);
  const at = params.get('at')?.match(/^(\d{1,2}):(\d{2})$/);
  if (!at) return;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric',
    minute: 'numeric', second: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(S.t0 * 1000)).map((x) => [x.type, +x.value || 0]));
  const target = S.t0 + ((+at[1] * 60 + +at[2]) - (parts.hour * 60 + parts.minute)) * 60 - parts.second;
  pause();
  S.t = Math.min(S.t1, Math.max(S.t0, target));
  render();
  const open = params.get('open');
  if (!open) return;
  // 'costliest', or a warning's two trains: open=FEEDER,CONNECTING (trip IDs can contain hyphens)
  const [ta, tb] = open.split(',');
  const find = () => open === 'costliest' ? S.worst : (S.upcoming ?? []).find((m) => m.ta === ta && m.tb === tb);
  for (let i = 0; i < 120 && !(find() && S.snap === snapshotFor(S.t) && !S.applying); i++) await wait(250);
  const m = find();
  if (m) { setTab('missed'); if (S.mobile) sheet.snap(1); board.openFor(m); }
}

// every recorded forecast, once, so the history at any moment is the same however you got there
async function precompute() {
  for (let k = 0; k < data.snapshots.length; k++) {
    if (S.fc[k]) continue;
    const { result } = await rpc('forecast', k, { background: true });
    S.fc[k] = result.map((r) => ({ ...r, snap: k }));
    if (S.mode !== 'now') refresh();
  }
  // The opening forecast painted from the build. Run it again here, in this tab, and say whether it matched.
  const { result: fresh, ms } = await rpc('verify', 0, { background: true });
  const sig = (rows) => rows.map((m) => `${m.ta}|${m.tb}|${m.short_by}|${m.next?.trip ?? ''}`).sort().join(',');
  const same = sig(fresh) === sig(S.fc[0]);
  S.fc[0] = fresh.map((r) => ({ ...r, snap: 0 }));
  // never into Live now: the recorded state is parked while live runs, so update the parked copy instead
  if (S.mode === 'now') { if (recorded?.state.snap === 0) recorded.state.forecast = S.fc[0]; }
  else if (S.snap === 0) { S.forecast = S.fc[0]; refresh(); }
  recordedEngine = recordedEngine.replace(/ · <a /, ` · opening forecast re-run here in ${ms} ms: ${same ? 'same result as the build' : 'updated'} · <a `);
  if (S.mode !== 'now') $('#engine').innerHTML = recordedEngine;
}

// ---------- the feed, as it updated ----------
let historyLoading = false;
async function ensureHistory() {
  if (historyLoading) return;
  historyLoading = true;
  try {
    // A seek can skip forecasts that idle work has not reached. These are needed
    // by the count the reader requested, so take one reader slot at a time.
    for (let j = 0; S.mode !== 'now' && j < snapshotFor(S.t); j++) {
      if (S.fc[j]) continue;
      const { result } = await rpc('forecast', j);
      S.fc[j] = result.map((r) => ({ ...r, snap: j }));
      if (S.mode !== 'now') refresh();
    }
  } finally { historyLoading = false; }
}

let snapshotTask;
function applySnapshot(k) {
  if (snapshotTask) return snapshotTask;
  S.applying = true;
  let succeeded = false;
  snapshotTask = updateSnapshot(k).then(() => { succeeded = true; }).finally(() => {
    S.applying = false; snapshotTask = null;
    if (succeeded && S.mode !== 'now' && S.snap !== snapshotFor(S.t)) applySnapshot(snapshotFor(S.t)).catch(fail);
  });
  return snapshotTask;
}

async function updateSnapshot(k) {
  const { result, ms, omitted } = await rpc('apply', k);
  S.fc[k] = result.map((r) => ({ ...r, snap: k }));
  if (S.mode === 'now' || k !== snapshotFor(S.t)) return;
  S.excluded = omitted;
  S.snap = k;
  S.queryMs = ms;
  S.forecast = S.fc[k];
  setLive(trips, data.snapshots[k]);
  map.setBaseForced([...new Set(S.forecast.flatMap((m) => [m.at, m.dest]))]);
  refresh();
  ensureHistory().catch(fail);
}

function snapshotFor(t) {
  let k = 0;
  data.snapshots.forEach((s, i) => { if (s.ts <= t) k = i; });
  return k;
}

// what had happened by time t: each connection from the last forecast issued before its moment
function history(t) { return warningHistory(data.snapshots, S.fc, t); }

function refresh() {
  const t = S.t;
  const upcoming = S.forecast.filter((m) => m.rd > t);
  if (S.mode === 'now') {
    for (const m of S.forecast) if (m.rd <= t && m.ra <= t) S.watched.set(key(m), { ...m, outcome: 'not known yet' });
  }
  const happened = S.mode === 'now' ? [...S.watched.values()].sort((a, b) => a.ra - b.ra) : history(t);
  S.upcoming = upcoming;
  S.history = happened;
  const omitted = S.mode === 'sched' ? 0 : nextTwenty(S.excluded ?? [], t).length;
  board.render({ t, mode: S.mode, upcoming, happened, lost: alreadyLost(S.forecast, t), noTrains: S.mode === 'now' && S.service?.noTrains,
    late: S.showLate && S.mode !== 'sched' ? nextTwenty(S.excluded ?? [], t) : [], omitted });
  headline(upcoming, happened);
  if (S.mode === 'now' && S.livePayload && !S.service?.noTrains) {
    const lines = [...runningLate(S.livePayload, 0, t)].sort((a, b) => b[1] - a[1]).slice(0, 2)
      .map(([l, seconds]) => `${lineOf(l).name} up to ${Math.round(seconds / 60)} min late`);
    if (lines.length) $('#why').textContent += ` Trains running late: ${lines.join(', ')}.`;
  }
  setForecastRange();
  const counts = new Map();
  for (const m of happened) {
    if (m.outcome !== 'came true') continue;
    const st = map.stopStation.get(m.stop_a);
    counts.set(st, (counts.get(st) ?? 0) + 1);
  }
  map.setMissed(S.mode === 'live' ? counts : new Map(), []);
}

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ARROW = '<svg class="arrow" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6h7M6.5 3l3 3-3 3"/></svg>';
const MODE_LINE = {
  sched: 'The timetable: on paper every one of these transfers works.',
  live: 'What the MBTA predicted that Wednesday morning, replayed.',
  now: "The MBTA's predictions right now, refreshed every 30 seconds.",
};
function costliestCard(w) {
  if (!w) return '';
  return `<button type="button" class="costliest" data-open-worst aria-label="Open the costliest connection: ${esc(lineOf(w.feeder).short)} to ${esc(lineOf(w.connect).short)} at ${esc(w.at)}">
    <span class="c-label">Costliest right now</span>
    <span class="c-route">${pillHTML(w.feeder)}${ARROW}${pillHTML(w.connect)}<span class="c-open">Open${ICON.chevron}</span></span>
    <span class="c-stn">${esc(w.at)}</span>
    <span class="c-facts"><span class="short">${dur(w.short_by)} short</span><span class="cost big">+${waitMin(w)} min</span></span>
  </button>`;
}

let kpiAnim;
function topStatus(counts) {
  const k = $('#kpiCount');
  if (!k) return;
  // the count rolls to its new value (21st.dev number ticker, as a short ease-out tween)
  const to = S.mode === 'sched' ? 0 : counts.count, from = +k.textContent || 0;
  if (to !== from) {
    kpiAnim?.cancel();
    if (reducedMotion()) k.textContent = to;
    else kpiAnim = tween(480, (e) => { k.textContent = Math.round(lerp(from, to, e)); }, { ease: ease.out });
  }
  $('#kpiLabel').textContent = S.mode === 'sched' ? 'missed on the timetable' : `at risk · ${counts.costly} cost 10+ min`;
  if (S.relateVersion) $('#kpiRelate').textContent = `Relate ${S.relateVersion} · in this tab`;
}

// the station in focus: the opened connection's, else the costliest one's
function hub() {
  const el = $('#hub');
  if (!el) return;
  const m = (board?.open && board.byKey?.get(board.open)) || S.worst;
  if (!m || S.mode === 'sched') { el.hidden = true; return; }
  const here = nextTwenty(S.upcoming ?? [], S.t).filter((x) => x.at === m.at).length;
  const late = Math.round((m.ra - m.sa) / 60);
  el.innerHTML = `<span class="hub-k">Focused hub</span><span class="hub-stn">${esc(m.at)}</span>
    <span class="hub-sub">${here} predicted miss${here === 1 ? '' : 'es'}${late > 0 ? ` · ${lineOf(m.feeder).short} ${late} min late` : ''}</span>`;
  el.hidden = false;
}

function headline(upcoming, happened) {
  const counts = headlineCounts(upcoming, S.t);
  topStatus(counts);
  if (S.mode === 'sched') $('#hub') && ($('#hub').hidden = true);
  $('#tabCount').textContent = S.mode === 'sched' || !counts.count ? '' : counts.count;
  $('#modeLine').textContent = MODE_LINE[S.mode];
  if (S.mode === 'now') {
    const noTrains = S.service?.noTrains;
    if (noTrains) { countAnim?.cancel(); $('#count').textContent = ''; }
    else countTo(counts.count);
    $('#countLabel').textContent = noTrains ? 'No trains running in Boston right now' : 'connections about to break';
    $('#countSub').textContent = noTrains ? (S.service.next ? `Next predicted service at ${hm(S.service.next)}. Checking again in 30 seconds.` : 'Checking again in 30 seconds.')
      : `in the next 20 minutes, as the MBTA predicts them now (${hms(S.updated)})`;
    $('#tally').innerHTML = noTrains ? '' : `<span><b>${counts.costly}</b> would cost a rider 10+ minutes</span><span>Outcomes are not known yet</span>`;
    const worst = noTrains ? null : costliest(upcoming, S.t);
    S.worst = worst;
    $('#costliest').innerHTML = costliestCard(worst);
    $('#why').textContent = noTrains ? `No trains are predicted in the next hour.${S.service.next ? ` Next predicted service at ${hm(S.service.next)}.` : ''} Live now will check again in 30 seconds.` : 'These are current predictions; outcomes are not known yet. Open a row to see the next chance and try holding a train.';
    return;
  }
  const live = S.mode === 'live';
  countTo(live ? counts.count : 0);
  if (!live) {
    $('#countLabel').textContent = 'missed on the timetable';
    $('#countSub').textContent = 'none, by definition: the timetable allows every transfer';
    $('#tally').innerHTML = '<span>Switch to <b>Recorded</b> to see what the predictions broke</span>';
    $('#costliest').innerHTML = '';
    $('#why').textContent = 'On the timetable every connection works, with time for the walk. Only the recorded predictions show them breaking.';
    return;
  }
  $('#countLabel').textContent = 'connections about to break';
  $('#countSub').textContent = `in the next 20 minutes, as the MBTA predicted them at ${hm(data.snapshots[Math.max(0, S.snap)].ts)}`;
  const c = outcomeCounts(happened);
  $('#tally').innerHTML = `<span><b>${counts.costly}</b> would cost a rider 10+ minutes</span>`
    + (happened.length ? `<span>So far <b>${c['came true']}</b> came true, <b>${c['false alarm']}</b> false alarm${c['false alarm'] === 1 ? '' : 's'}</span>` : '');
  const worst = costliest(upcoming, S.t);
  S.worst = worst;
  $('#costliest').innerHTML = costliestCard(worst);
  const late = runningLate(data, Math.max(0, S.snap), S.t);
  const lines = [...late].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([r, sec]) => `${pillHTML(r, lineOf(r).name)} up to ${Math.round(sec / 60)} min late`);
  $('#why').innerHTML = lines.length ? `Trains running late now: ${listJoin(lines)}.` : '';
  hub();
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
  $('#playHint').hidden = true;
  S.flash.clear();
  S.playing = true;
  rpc.setBackgroundPaused(true);
  timeline.setPlaying(true, false);
  loop();
}
function pause() { S.playing = false; rpc.setBackgroundPaused(document.hidden); timeline.setPlaying(false, S.t >= S.t1 - 1); }
function togglePlay() { S.playing ? pause() : play(); }
function seek(t, { end } = {}) {
  if (S.mode === 'now') return;
  if (end) return;
  if (S.playing) pause();
  S.t = Math.min(t, S.t1);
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
    if (document.hidden) { lastFrame = 0; return; }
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
  if (S.mode !== 'now' && k !== S.snap && !S.applying && S.snap >= 0) applySnapshot(k).catch(fail);
  if (live && S.playing && t > prevT) {
    for (const m of S.forecast) {
      if (m.ra > prevT && m.ra <= t) {
        map.fire(map.stopStation.get(m.stop_a));
        S.flash.set(m.tb, { kind: 'gone', predicted: !(m.outcome === 'came true' && m.resolveAt <= t), from: m.ra, until: m.ra + 150 });
        S.flash.set(m.ta, { kind: 'arrive', from: m.ra, until: m.ra + 90 });
      }
    }
  }
  prevT = t;
  for (const [id, f] of S.flash) if (t > f.until || t < f.from - 5) S.flash.delete(id);
  if (now - lastBoard > 250 || !S.playing) { lastBoard = now; if (S.snap >= 0) refresh(); }

  paintTrains(now);
  timeline.setTime(t, live);
}

function paintTrains(now = performance.now()) {
  const t = S.t, live = S.mode !== 'sched';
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
      gone: live && fl?.kind === 'gone', predicted: !!fl?.predicted, arrive: live && fl?.kind === 'arrive',
    });
  }
  if (S.blend && b >= 1) S.blend = null;
  map.setTrains(states);
  S.trainStates = states;
}

// ---------- timetable vs recorded ----------
function setMode(mode) {
  if (mode === 'now') { startLive(); return; }
  stopLive();
  if (S.mode === 'now') {
    Object.assign(S, recorded.state);
    trips = recorded.trips;
    $('#snapshot').textContent = recordedFraming;
    $('#footLine').textContent = recordedFoot ?? $('#footLine').textContent;
    $('#engine').innerHTML = recordedEngine;
    timeline.setRealtime(false);
    search.setLiveMode(false, queries.hybrid);
    setForecastRange();
    map.setBaseForced([...new Set(S.forecast.flatMap((m) => [m.at, m.dest]))]);
    S.focus = null;
    S.flash.clear();
    map.setFocus(null);
    map.setSelectedPath(null);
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
  const end = Math.max(S.t1, S.t + 1200);
  // one bar per two minutes of the replay: what the at-risk count reads at that moment (none in Live now)
  const bars = S.mode === 'now' ? [] : riskSeries(data.snapshots, S.fc, S.t0, S.t1, 120, S.mode === 'sched');
  const sig = `${S.t0}|${end}|${bars.map((b) => (b.pending ? '-' : `${b.count}.${b.costly}`))}`;
  if (timeline.rangeSig === sig) return;
  timeline.rangeSig = sig;
  timeline.setRange(S.t0, end, bars);
}

function liveTick() {
  if (S.mode !== 'now') return;
  S.t = S.t0 = Date.now() / 1000;
  S.t1 = S.t0 + 3600;
  const service = liveService(S.livePayload, S.t);
  if (service.noTrains && !S.service?.noTrains) map.fitAll(true);
  S.service = service;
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
  if (liveCache.result) liveCache.showCached(showLive);
  else liveStatus('Fetching current MBTA predictions. The recorded hour stays available while they load.');
  await updateLive(generation);
}

async function updateLive(generation) {
  if (document.hidden || generation !== liveGeneration) return;
  const delay = liveCache.refreshDelay();
  if (delay) {
    if (S.mode !== 'now') liveStatus('Waiting for the next MBTA update to keep requests at least 30 seconds apart.');
    liveTimer = setTimeout(() => updateLive(generation), delay);
    return;
  }
  liveCache.lastFetch = Date.now();
  liveController = new AbortController();
  const timeout = setTimeout(() => liveController?.abort(), 20000);
  try {
    const payload = await fetchLive(data, { signal: liveController.signal });
    if (generation !== liveGeneration || document.hidden) return;
    const { result, stats, ms, omitted } = await rpc('live', payload);
    if (generation !== liveGeneration || document.hidden) return;
    liveCache.result = { payload, result, stats, ms, omitted };
    showLive(liveCache.result);
    liveTimer = setTimeout(() => updateLive(generation), liveCache.refreshDelay());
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

function showLive({ payload, result, stats, ms, omitted }) {
  if (S.mode !== 'now') {
    recorded = { state: { t: S.t, t0: S.t0, t1: S.t1, snap: S.snap, forecast: S.forecast, excluded: S.excluded, queryMs: S.queryMs }, trips };
    S.mode = 'now';
    S.service = null;
    S.forecast = [];
    S.focus = null;
    S.flash.clear();
    S.blend = null;
    map.setFocus(null);
    map.setSelectedPath(null);
    board.open = null;
    search.setLiveMode(true, queries.words);
    timeline.setRealtime(true);
    modeChrome('now');
  }
  S.t = Date.now() / 1000;
  refresh(); // retain rows whose moment passed before replacing the forecast
  S.forecast = result.map((m) => ({ ...m, outcome: 'not known yet', liveAt: payload.snapshots[0].ts }));
  S.excluded = omitted;
  S.updated = payload.snapshots[0].ts;
  S.liveStats = stats;
  S.livePayload = payload;
  S.queryMs = ms;
  trips = buildTrips(payload, (id) => map.stopStation.get(id));
  setLive(trips, payload.snapshots[0]);
  map.setBaseForced([...new Set(S.forecast.flatMap((m) => [m.at, m.dest]))]);
  $('#footLine').textContent = `Live MBTA predictions · Relate ${stats.version} in this tab`;
  $('#playHint').hidden = true;
  $('#snapshot').textContent = 'Live MBTA predictions from api-v3.mbta.com, fetched every 30 seconds. Outcomes are not known until the trains run; accuracy is measured on the recorded hours.';
  $('#engine').textContent = `Relate ${stats.version} in memory, rebuilt in ${ms} ms. ${stats.trips} trains, ${stats.alerts} alerts. ${payload.stats.mappedStops} stop events mapped to existing platforms. ${payload.stats.addedStops} stop events outside the network map were added.${payload.stats.droppedStops ? ` ${payload.stats.droppedStops} stop events had no stop metadata.` : ''}`;
  liveStatus('');
  $('#mode [data-mode=now]').removeAttribute('aria-busy');
  liveTick();
  clearInterval(liveClock);
  liveClock = setInterval(liveTick, 1000);
  layout(false);
}


// ---------- focus, selection, what-if ----------
function showDetail(open) {
  queueMicrotask(hub);
  $('#side').dataset.view = open ? 'detail' : 'summary';
  $('#summary').hidden = open && !S.mobile;
  $('#explore').dataset.detail = open ? 'open' : '';
  if (S.mobile && open) sheet.snap(0);
}

function openQuery(text) {
  setTab('query');
  const box = $('#cypher');
  box.value = text;
  box.dispatchEvent(new Event('input'));
  $('#cypherRun').click();
  box.focus({ preventScroll: true });
}
function focusOn(m) {
  m = board?.byKey.get(board.open) ?? m;
  S.focus = m;
  map.setFocus(m ? { stations: [map.stopStation.get(m.stop_a), map.stopStation.get(m.stop_b)] } : null);
  // Hover must not rebuild the board between pointerdown and click.
  // Paint the map only; selection below owns clock and board updates.
  if (!S.playing) paintTrains();
}

function selectRow(m) {
  map.setSelectedPath(null);
  focusOn(m);
  if (!m) { S.flash.clear(); render(); return; }
  if (S.mobile) sheet.snap(0);
  pause();
  // Opening a warning never moves the clock: play or scrub to watch it happen.
  prevT = S.t;
  S.flash.clear();
  const confirmed = m.outcome === 'came true' && m.resolveAt != null && S.t >= m.resolveAt;
  S.flash.set(m.tb, { kind: 'gone', predicted: !confirmed, from: S.t - 30, until: Infinity });
  S.flash.set(m.ta, { kind: 'arrive', from: S.t - 30, until: Infinity });
  if (confirmed) map.fire(map.stopStation.get(m.stop_a));
  S.userMoved = true;
  // frame the transfer with its neighbourhood, so the approaching trains and nearby stations stay in view
  map.flyTo(map.camFor([map.stopStation.get(m.stop_a), map.stopStation.get(m.stop_b)], { maxZoom: 4, minSpan: 320 }), true, 900);
  render();
}

async function matchedPath(m) {
  if (m.matchedPath) return m.matchedPath;
  const { result } = await rpc(m.liveAt != null ? 'live-path' : 'path', m);
  return result;
}

function showMatchedPath(graph) {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const stops = [graph.roles.arrival, graph.roles.connecting].map((id) => nodes.get(id));
  const walk = graph.relationships.find((e) => e.type === 'TRANSFER'
    && e.source === graph.roles.arrival && e.target === graph.roles.connecting);
  const stations = stops.map((s) => s.properties.station);
  map.setSelectedPath({ stations, walk: walk ? { a: stations[0], b: stations[1] } : null });
}

async function holdTrain(m, secs, background = false) {
  const { result, ms, stations } = await rpc(S.mode === 'now' ? 'live-hold' : 'hold', { tb: m.tb, seq: m.seq_b, secs, liveAt: m.liveAt, snap: m.snap ?? S.snap }, { background });
  if (!background && result.broken?.length) {
    // Show where the hold reaches: the transfer, and the stations further along where it breaks a connection.
    const byName = new Map([...map.stations.values()].map((st) => [st.name, st.id]));
    const ids = [...new Set([map.stopStation.get(m.stop_a), map.stopStation.get(m.stop_b), ...result.broken.map((x) => byName.get(x.at))].filter(Boolean))];
    map.setFocus({ stations: ids });
    map.flyTo(map.camFor(ids, { maxZoom: 5, minSpan: 150 }), true, 900);
  }
  return { ...result, ms };
}

async function runSearch({ qvec, text }) {
  const t = Math.round(S.t);
  const { result, ms, stations } = await rpc(S.mode === 'now' ? 'live-words' : qvec ? 'hybrid' : 'words', { qvec, text, t });
  return { result, ms, stations, t: S.t };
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

function bindDrawer() {
  const box = $('#cypher'), out = $('#cypherOut');
  $('#starters').innerHTML = STARTERS.map(([label], i) => `<button type="button" class="chip" data-i="${i}">${label}</button>`).join('');
  const grow = () => { box.style.height = 'auto'; box.style.height = `${Math.min(440, box.scrollHeight + 2)}px`; };
  box.addEventListener('input', grow);
  requestAnimationFrame(grow);
  $('#starters').addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    box.value = STARTERS[+b.dataset.i][1](queries);
    grow();
    run();
  });
  // line names in results read as the line pills used everywhere else
  const lineByName = new Map();
  for (const id of Object.keys(data.lines)) { lineByName.set(data.lines[id].name ?? id, id); lineByName.set(lineOf(id).name, id); lineByName.set(id, id); }
  const cell = (v) => {
    if (v == null) return '<td class="nil">null</td>';
    if (typeof v === 'number') return `<td class="num">${Number.isInteger(v) ? v : v.toFixed(2)}</td>`;
    if (typeof v === 'string') return `<td>${lineByName.has(v) ? pillHTML(lineByName.get(v), v) : esc(v)}</td>`;
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return `<td><span class="cell-list">${v.map((x) => lineByName.has(x) ? pillHTML(lineByName.get(x), x) : `<span class="cell-chip">${esc(x)}</span>`).join('')}</span></td>`;
    return `<td class="json">${esc(JSON.stringify(v))}</td>`;
  };
  const run = async () => {
    out.innerHTML = '<p class="meta busy">Running in Relate…</p>';
    try {
      const { result, ms } = await rpc('read', box.value);
      const cols = result.length ? Object.keys(result[0]) : [];
      out.innerHTML = `<p class="meta"><b>${result.length}</b> row${result.length === 1 ? '' : 's'} · ${ms} ms in Relate${result.length > 50 ? ' · first 50 shown' : ''}</p>`
        + (cols.length ? `<div class="tablewrap" tabindex="0" aria-label="Query results"><table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${result.slice(0, 50)
          .map((r) => `<tr>${cols.map((c) => cell(r[c])).join('')}</tr>`).join('')}</tbody></table></div>` : '');
      // a soft edge says there is more to the side, only when the table is wider than its box
      const wrap = out.querySelector('.tablewrap');
      if (wrap) wrap.classList.toggle('scrolls', wrap.scrollWidth > wrap.clientWidth + 1);
      const names = new Set(result.flatMap((r) => Object.values(r)).filter((v) => typeof v === 'string'));
      const hit = [...map.stations.values()].filter((st) => names.has(st.name) || names.has(st.id)).map((st) => st.id);
      map.setCorridor(hit.length ? { stations: hit, links: [] } : null);
    } catch (err) {
      out.innerHTML = `<p class="err">${ICON.caution}<span>${esc(String(err.message).split('\n')[0])}</span></p>`;
    }
  };
  $('#cypherRun').addEventListener('click', run);
  $('#cypherCopy').addEventListener('click', () => {
    navigator.clipboard?.writeText(box.value).then(() => { const l = $('#cypherCopy span'); l.textContent = 'Copied'; setTimeout(() => { l.textContent = 'Copy'; }, 1400); }, () => {});
  });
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
  if (which === 'missed') board.scheduleWindow();
  if (S.mobile && sheet.index === 2) sheet.snap(1);
}

// a popover sits beside the control that opened it, inside the window
function placePop(pop, anchor) {
  if (!pop?.matches(':popover-open')) return;
  const a = anchor.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight, m = 10;
  let x = Math.min(innerWidth - w - m, Math.max(m, a.left + a.width / 2 - w / 2));
  let y = a.bottom + 8;
  if (y + h > innerHeight - m) y = Math.max(m, a.top - h - 8);
  if (anchor.closest('#mapctl') && !S.mobile) { x = a.left - w - 10; y = Math.min(innerHeight - h - m, Math.max(m, a.bottom - h)); }
  pop.style.left = `${Math.round(x)}px`; pop.style.top = `${Math.round(y)}px`;
}

function bindChrome() {
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[popovertarget]');
    if (b) requestAnimationFrame(() => placePop(document.getElementById(b.getAttribute('popovertarget')), b));
  }, true);
  // the costliest example and the severely late trains are one click away from the headline
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-open-worst]') && S.worst) {
      setTab('missed');
      if (S.mobile) sheet.snap(1);
      board.openFor(S.worst);
    }
    if (e.target.closest('[data-show-late]')) { S.showLate = !S.showLate; refresh(); }
  });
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
    rpc.setBackgroundPaused(document.hidden || S.playing);
    if (document.hidden) {
      cancelAnimationFrame(raf); map.stopMotion(); countAnim?.cancel();
    } else {
      if (S.playing || S.blend) loop();
      else render();
      map.place(); board.scheduleWindow();
    }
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

function fitKey() {}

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
      $('#exploreHead').after($('#detail'));
    } else {
      document.body.appendChild($('#timeline'));
      $('#side').appendChild($('#detail'));
    }
    $('#summary').hidden = !mobile && $('#side').dataset.view === 'detail';
    sheet.enable(mobile);
  }
  const vw = innerWidth, vh = innerHeight;
  let region;
  if (mobile) {
    const top = $('#topbar').getBoundingClientRect().bottom + 6;
    const head = $('#exploreHead').offsetHeight;
    region = { x: 8, y: top, w: vw - 16, h: Math.max(160, vh - head - top - 10) };
    $('#mapctl').style.bottom = `${head + 14}px`;
  } else {
    const top = $('#topbar').getBoundingClientRect().bottom, ex = $('#explore').getBoundingClientRect();
    const tl = $('#timeline').getBoundingClientRect();
    region = { x: 12, y: top + 70, w: ex.left - 24, h: tl.top - top - 82 };
    $('#mapctl').style.bottom = '';
  }
  fitKey();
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
  $('#countSub').textContent = 'Relate could not start in this browser. Try a current Chrome, Edge, Firefox or Safari.';
}

// ?debug exposes the controls, for deterministic screenshots and for recording the demo
if (new URLSearchParams(location.search).has('debug')) {
  window.__layover = { S, play, pause, setMode, seek: (t) => { pause(); S.t = t; render(); }, get map() { return map; }, get board() { return board; }, rpc };
}

boot().catch(fail);
