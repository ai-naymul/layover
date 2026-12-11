import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nextTwenty, alreadyLost, headlineCounts, warningHistory, costliest, timeBasis, liveService, outcomeCounts, outcomeSummary, closeCall } from '../src/presentation.js';
import { Sheet } from '../src/sheet.js';
import { STARTERS } from '../src/starters.js';

test('one departure window excludes departed trains and includes its twenty minute boundary', () => {
  const rows = [{ rd: 0, ra: 500 }, { rd: -1, ra: 300 }, { rd: 1, ra: 2000 },
    { rd: 1200, next: { dep: 1800 } }, { rd: 1201, next: { dep: 10000 } }];
  assert.deepEqual(nextTwenty(rows, 0), rows.slice(2, 4));
  assert.deepEqual(alreadyLost(rows, 0), rows.slice(0, 2));
  assert.deepEqual(headlineCounts(rows, 0), { count: 2, costly: 1 });
  assert.equal(costliest(rows, 0), rows[3]);
});

test('history keeps the last forecast before a pair moment once, independent of seeking', () => {
  const snapshots = [{ ts: 0 }, { ts: 600 }, { ts: 1200 }];
  const a = { ta: 'a', tb: 'b', ra: 540, outcome: 'came true' };
  const b = { ...a, ra: 780, resolveAt: 850, snap: 1 };
  const fc = [[a], [b], []];
  assert.deepEqual(warningHistory(snapshots, fc, 550), [a]);
  assert.deepEqual(warningHistory(snapshots, fc, 800), [{ ...b, outcome: 'pending' }]);
  assert.deepEqual(warningHistory(snapshots, fc, 900), [b]);
  assert.deepEqual(warningHistory(snapshots, fc, 550), [a]);
});

test('close-call precision includes shortfalls and margins strictly under sixty seconds', () => {
  for (const margin of [-59, 0, 59]) assert.equal(closeCall({ rd: 200 + margin, ra: 100, walk: 100 }), true);
  for (const margin of [-60, 60]) assert.equal(closeCall({ rd: 200 + margin, ra: 100, walk: 100 }), false);
});

test('no service means no predictions in the next hour, independent of total trips or misses', () => {
  const payload = (events) => ({ snapshots: [{ live: { train: events } }] });
  assert.deepEqual(liveService(payload([]), 100), { noTrains: true, next: null });
  assert.deepEqual(liveService(payload([['s', 99, 100]]), 100), { noTrains: true, next: null });
  assert.deepEqual(liveService(payload([['s', null, 3701]]), 100), { noTrains: true, next: 3701 });
  assert.deepEqual(liveService(payload([['s', null, 3700]]), 100), { noTrains: false, next: 3700 });
  assert.deepEqual(headlineCounts([], 100), { count: 0, costly: 0 });
});

test('all four outcome states have their own counts and assumed times are labelled', () => {
  assert.deepEqual(outcomeCounts(['came true', 'false alarm', 'disputed', 'pending'].map((outcome) => ({ outcome }))),
    { 'came true': 1, 'false alarm': 1, disputed: 1, pending: 1, unknown: 0 });
  assert.equal(outcomeSummary([{ outcome: 'disputed' }]), '0 came true, 0 false alarms, 1 disputed, 0 pending');
  assert.equal(timeBasis(false), 'timetable, no prediction yet');
  assert.equal(timeBasis(true), 'predicted');
});

test('phone sheet opens at the detent that exposes the actionable board', () => {
  const el = { style: {} }, sheet = Object.create(Sheet.prototype);
  Object.assign(sheet, { el, detents: () => [0, 310, 650] });
  sheet.enable(true);
  assert.equal(sheet.index, 1);
  assert.equal(sheet.y, 310);
  assert.match(el.style.transform, /310.0px/);
});

test('all starter Cypher lines fit the displayed forty-four character limit', () => {
  for (const [label, query] of STARTERS.slice(1)) for (const line of query({}).split('\n')) assert.ok(line.length <= 44, `${label}: ${line}`);
});

test('hover paints the map without rebuilding the board during a pointer click', () => {
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('function focusOn(m)'), source.indexOf('\nfunction selectRow'));
  let paints = 0;
  const m = { ta: 'a', tb: 'b', stop_a: 'x', stop_b: 'y' }, S = { playing: false };
  const map = { stopStation: new Map([['x', 'X'], ['y', 'Y']]), setFocus(f) { assert.deepEqual(f.stations, ['X', 'Y']); } };
  const focus = new Function('S', 'map', 'board', 'paintTrains', 'render', `${body}; return focusOn;`)(
    S, map, { byKey: new Map() }, () => paints++, () => assert.fail('hover must not rebuild clickable rows'));
  focus(m);
  assert.equal(S.focus, m);
  assert.equal(paints, 1);
});

test('live no-service tick restores the core network frame once on entering that state', () => {
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('function liveTick()'), source.indexOf('\nasync function startLive()'));
  const S = { mode: 'now', livePayload: { snapshots: [{ live: {} }] } };
  let fits = 0;
  const tick = new Function('S', 'map', 'liveService', 'setForecastRange', 'render', `${body}; return liveTick;`)(
    S, { fitAll: () => fits++ }, liveService, () => {}, () => {});
  tick(); tick();
  assert.equal(S.service.noTrains, true);
  assert.equal(fits, 1);
});

test('live headline distinguishes no service from a numeric zero and includes a known next service', () => {
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('const esc = (v)'), source.indexOf('\nlet countAnim;'));
  const els = Object.fromEntries(['#count', '#countLabel', '#countSub', '#tally', '#costliest', '#why', '#tabCount', '#modeLine']
    .map((id) => [id, { textContent: '', innerHTML: '' }]));
  const S = { mode: 'now', t: 0, updated: 0, service: { noTrains: true, next: 4000 } };
  let count;
  const headline = new Function('S', '$', 'headlineCounts', 'hms', 'hm', 'countTo', 'costliest', 'outcomeCounts', 'runningLate', 'listJoin',
    'lineOf', 'pillHTML', 'ICON', 'dur', 'waitMin', 'data', `let countAnim; ${body}; return headline;`)(
    S, (id) => els[id], headlineCounts, () => '12:00:00 AM', () => '1:06 AM', (n) => count = n, () => null, () => ({}), () => new Map(),
    (xs) => xs.join(', '), () => ({ short: '' }), () => '', { chevron: '' }, (s) => `${s} s`, () => 0, { snapshots: [{ ts: 0 }] });
  headline([], []);
  assert.match(els['#countLabel'].textContent, /No trains running in Boston right now/);
  assert.match(els['#why'].textContent, /Next predicted service at 1:06 AM/);
  assert.equal(count, undefined);
  S.service.noTrains = false;
  headline([], []);
  assert.equal(count, 0);
  assert.match(els['#countLabel'].textContent, /connections about to break/);
  assert.match(els['#countSub'].textContent, /in the next 20 minutes/);
});

test('each timeline bar is the at-risk count the headline shows at that moment', async () => {
  const { riskSeries, headlineCounts } = await import('../src/presentation.js');
  const snaps = [{ ts: 0 }, { ts: 600 }];
  const early = [{ rd: 300, next: { dep: 1200 } }, { rd: 900, next: { dep: 960 } }];   // a 15-min wait, a 1-min wait
  const later = [{ rd: 900, next: { dep: 960 } }];
  const bars = riskSeries(snaps, [early, later], 0, 840, 120);
  assert.deepEqual(bars.map((b) => b.t), [0, 120, 240, 360, 480, 600, 720]);
  assert.deepEqual(bars[0], { t: 0, count: 2, costly: 1 });
  assert.deepEqual(bars[3], { t: 360, count: 1, costly: 0 }, 'the 300 departure has gone');
  assert.deepEqual(bars[5], { t: 600, count: 1, costly: 0 }, 'the second forecast takes over at its timestamp');
  for (const b of bars) {
    const fc = b.t >= 600 ? later : early;
    assert.deepEqual({ count: b.count, costly: b.costly }, headlineCounts(fc.filter((m) => m.rd > b.t), b.t));
  }
  assert.deepEqual(riskSeries(snaps, [early], 0, 840, 120)[5], { t: 600, pending: true }, 'a forecast not run yet is pending, not zero');
  assert.ok(riskSeries(snaps, [early, later], 0, 840, 120, true).every((b) => b.count === 0 && b.costly === 0),
    'nothing misses on the timetable');
});

test('timeline bars cover the replay, and the band covers the next twenty minutes', async () => {
  const { riskSeries } = await import('../src/presentation.js');
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('function setForecastRange()'), source.indexOf('\nfunction liveTick()'));
  const S = { t: 600, t0: 0, t1: 3600, mode: 'live', fc: [[{ rd: 700, next: null }]] };
  const data = { snapshots: [{ ts: 0 }] };
  let bars, rangeEnd;
  const timeline = { setRange: (a, b, m) => { bars = m; rangeEnd = b; } };
  const set = new Function('S', 'timeline', 'riskSeries', 'data', `${body}; return setForecastRange;`)(S, timeline, riskSeries, data);
  set();
  assert.equal(rangeEnd, 3600);
  assert.equal(bars.length, 30);
  assert.deepEqual(bars[5], { t: 600, count: 1, costly: 0 });
  S.t = 3500;
  set();
  assert.equal(rangeEnd, 4700, 'the range still reaches twenty minutes past the playhead');
  assert.ok(bars.length === 30 && bars.every((b) => b.t < 3600), 'no bar for moments the replay never reaches');
  S.mode = 'now';
  set();
  assert.deepEqual(bars, [], 'Live now has no recorded morning to chart');
  const { Timeline } = await import('../src/timeline.js');
  const style = () => ({ style: {} });
  const tl = Object.create(Timeline.prototype);
  Object.assign(tl, { t0: 0, t1: 3600, benchSeconds: 1200, marks: [],
    band: style(), fill: style(), head: style(), clockT: {}, clockRel: {},
    track: { setAttribute() {} }, root: { classList: { toggle() {} } } });
  tl.setTime(600);
  assert.equal(tl.band.style.left, '16.667%');
  assert.equal(tl.band.style.width, '33.333%');
});

test('running late reads stop events of excluded trains, not warning rows', async () => {
  const { runningLate } = await import('../src/presentation.js');
  const payload = { trips: [{ id: 'late', line: 'Red', mid: 1000, events: [['x', 1, 100, 110]] },
    { id: 'other', line: 'Blue', mid: 1000, events: [['y', 1, 200, 220]] }],
    snapshots: [{ live: { late: [['x', 2200, null]], other: [['y', 1210, 1240]] } }] };
  assert.deepEqual([...runningLate(payload, 0, 1000)], [['Red', 1100], ['Blue', 20]]);
});

test('typed station search explains its graph scope even when no alert matches', async () => {
  globalThis.document = { createElement: () => ({ getContext: () => ({ measureText: (s) => ({ width: s.length * 7 }) }) }) };
  const { Search } = await import('../src/search.js');
  const s = Object.create(Search.prototype);
  s.results = { innerHTML: '', querySelectorAll: () => [] }; s.hooks = { select() {} };
  s.show({ result: [], ms: 1, t: 0, stations: [{ name: 'Back Bay' }] }, 'by words');
  assert.match(s.results.innerHTML, /Station names resolved in the graph: Back Bay/);
  assert.match(s.results.innerHTML, /No alert matches these words at that station/);
});

test('rapid seeks never publish an older in-flight snapshot and request the latest one next', async () => {
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('let historyLoading'), source.indexOf('// what had happened by time t'));
  const S = { t: 600, snap: 0, mode: 'live', fc: [[]] }, pending = [];
  const rpc = (type, k) => new Promise((resolve) => { pending.push({ type, k, resolve }); });
  const apply = new Function('S', 'data', 'rpc', 'map', 'trips', 'setLive', 'refresh', 'fail', `${body}; return applySnapshot;`)(
    S, { snapshots: [{ ts: 0 }, { ts: 600 }, { ts: 1200 }] }, rpc,
    { setBaseForced() {} }, [], () => {}, () => {}, (error) => assert.fail(error));
  const first = apply(1);
  S.t = 1200;
  assert.equal(apply(2), first, 'one snapshot request in flight');
  pending.shift().resolve({ result: [], omitted: [], ms: 1 });
  await first;
  assert.equal(S.snap, 0, 'stale result was cached without changing the displayed forecast');
  assert.equal(pending[0].k, 2);
  pending.shift().resolve({ result: [], omitted: [], ms: 1 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(S.snap, 2);
  assert.equal(S.applying, false);
});

test('the opening forecast re-check never writes recorded rows into Live now', async () => {
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('async function precompute('), source.indexOf('\n// ---------- the feed, as it updated'));
  const live = [{ ta: 'live', tb: 'x' }], fresh = [{ ta: 'recorded', tb: 'y', short_by: 1 }];
  const recorded = { state: { snap: 0, forecast: [] } };
  const S = { mode: 'now', snap: 0, forecast: live, fc: [fresh, [], [], [], [], [], []] };
  const data = { snapshots: [{}, {}, {}, {}, {}, {}, {}] };
  const run = new Function('S', 'data', 'rpc', 'refresh', 'recorded', '$', 'recordedEngine',
    `${body}; return precompute;`)(S, data, async () => ({ result: fresh, ms: 1 }), () => {}, recorded, () => ({ innerHTML: '' }), 'x · <a ');
  await run();
  assert.equal(S.forecast, live, 'Live now keeps its own forecast');
  assert.deepEqual(recorded.state.forecast.map((m) => m.ta), ['recorded'], 'the parked recorded state gets the re-run');
});
