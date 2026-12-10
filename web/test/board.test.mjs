import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDOM, boardDOM } from './dom.mjs';
installDOM();
const { Board } = await import('../src/board.js');

const warning = { ta: 'a', tb: 'b', feeder: 'Red', connect: 'Orange', at: 'Hub', dest: 'Hub',
  sa: 100, sd: 170, ra: 200, rd: 170, walk: 60, short_by: 90, seq_b: 1 };

test('delegated row click opens proof, selects the warning and renders the matched graph', async () => {
  const { list, rows, listeners } = boardDOM();
  let selected, clock = 0, paths = 0;
  const b = new Board(list, { hover() {}, select(m) { selected = m; clock = m ? m.ra + 25 : clock; },
    path() { paths++; return {
      roles: { feeder: 1, arrival: 2, connecting: 3, missed: 4 },
      nodes: [1, 2, 3, 4].map((id) => ({ id, labels: [id === 1 || id === 4 ? 'Trip' : 'Stop'], properties: { id: String(id) } })),
      relationships: [{ id: 1, type: 'STOPS_AT', source: 1, target: 2, properties: { ra: 200 } },
        { id: 2, type: 'TRANSFER', source: 2, target: 3, properties: { min_time: 60 } },
        { id: 3, type: 'STOPS_AT', source: 4, target: 3, properties: { rd: 170, sd: 170 } }],
    }; } });
  b.render({ t: 0, mode: 'live', upcoming: [warning], happened: [] });
  const target = { closest: (selector) => selector === '.row-main' ? { closest: () => rows.get('a|b') } : null };
  listeners.pointerover({ target: { closest: () => rows.get('a|b') } });
  listeners.click({ target });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(b.open, 'a|b');
  assert.equal(rows.get('a|b').open, true);
  assert.equal(selected, warning);
  assert.equal(clock, 225);
  assert.match(rows.get('a|b').more.innerHTML, /What Relate matched/);
  assert.match(rows.get('a|b').more.innerHTML, /data-hold="60"/);
  assert.equal(paths, 1);
  assert.match(rows.get('a|b').host.innerHTML, /matched-graph/);
  assert.match(list.html, /aria-expanded="true"/);
  listeners.click({ target });
  assert.equal(b.open, null);
});

test('a selected warning survives a seek while its next snapshot is loading', () => {
  const { list, rows, listeners } = boardDOM();
  const b = new Board(list, { hover() {}, select() {}, path: () => null });
  b.render({ t: 0, mode: 'live', upcoming: [warning], happened: [] });
  listeners.click({ target: { closest: (s) => s === '.row-main' ? { closest: () => rows.get('a|b') } : null } });
  b.render({ t: 225, mode: 'live', upcoming: [], happened: [] });
  assert.equal(b.open, 'a|b');
  assert.ok(rows.get('a|b'));
  assert.match(rows.get('a|b').more.innerHTML, /What Relate matched/);
});

test('live holds use the connecting departure deadline and label close calls beside buttons and row', () => {
  const b = Object.create(Board.prototype);
  b.hooks = {};
  const m = { ...warning, ra: 100, rd: 140, short_by: 20 };
  b.state = { mode: 'now', t: 120 };
  assert.match(b.proof(m, 348), /data-hold="60"/);
  assert.match(b.proof(m, 348), /Decide by/);
  assert.match(b.proof(m, 348), /Close call: on the recorded weekday about half of the warnings this close came true/);
  assert.match(b.row(m, 'soon'), /close call/);
  b.state.t = 140;
  assert.doesNotMatch(b.proof({ ...m, ra: 200 }, 348), /data-hold=/);
  assert.match(b.row({ ...m, predicted: false, next: { dep: 300, live: false } }, 'soon'), /timetable, no prediction yet/);
});

test('no-service board state is distinct from zero misses and does not duplicate its note', () => {
  const { list } = boardDOM(), b = new Board(list, { hover() {}, select() {}, path: () => null });
  b.render({ t: 0, mode: 'now', upcoming: [], happened: [], noTrains: true });
  assert.equal((list.html.match(/No trains running in Boston right now/g) ?? []).length, 1);
  assert.doesNotMatch(list.html, /No missed connections predicted/);
  b.render({ t: 0, mode: 'now', upcoming: [], happened: [], noTrains: false });
  assert.match(list.html, /No missed connections predicted right now/);
});

test('decision queue groups a connecting train and wait station, orders deadlines and filters either line', async () => {
  const { decisionGroups } = await import('../src/decisions.js');
  const a = { ...warning, snap: 0 }, b = { ...warning, ta: 'c', feeder: 'Blue', rd: 175 };
  const c = { ...warning, tb: 'other', dest: 'Other', rd: 160 };
  const g = decisionGroups([a, b, c, { ...a, tb: 'past', rd: 0 }], 0);
  assert.deepEqual(g.map((r) => r.deadline), [160, 170]);
  assert.equal(g[1].warnings.length, 2);
  assert.equal(decisionGroups([a, b, c], 0, 'Blue')[0].warnings.length, 2);
  assert.equal(decisionGroups([a], 170).length, 0);
});

test('decision queue computes all three holds as background work, then opens the chosen warning', async () => {
  const { list, listeners } = boardDOM();
  const calls = [];
  const b = new Board(list, { hover() {}, select() {}, path: () => null,
    hold: async (m, seconds, background) => { calls.push([m.tb, seconds, background]); return { saved: [m], broken: [], cohort: 4, at: 0 }; } });
  b.render({ t: 0, mode: 'live', upcoming: [warning], happened: [] });
  listeners.click({ target: { closest: (s) => s === '[data-view]' ? { dataset: { view: 'queue' } } : null } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [['b', 30, true], ['b', 60, true], ['b', 120, true]]);
  assert.match(list.html, /Decide by/);
  assert.match(list.html, /1 of 4/);
  listeners.click({ target: { closest: (s) => s === '[data-open]' ? { dataset: { open: 'a|b' } } : null } });
  assert.equal(b.queueView, false);
  assert.equal(b.open, 'a|b');
});

test('hold result names the saved and broken denominator and cohort horizon beside the result', async () => {
  const b = Object.create(Board.prototype), out = {};
  b.byKey = new Map([['a|b', warning]]);
  b.hooks = { hold: async () => ({ saved: [warning], broken: [], cohort: 4, before: 2, after: 1, at: 0, ms: 3 }) };
  const li = { dataset: { key: 'a|b' }, querySelector: () => out };
  await b.runHold({ closest: () => li, dataset: { hold: 60 } });
  assert.match(out.innerHTML, /Relate checked the 4 connections to and from this train in the hour after/);
  assert.match(out.innerHTML, /1 becomes possible \(.+\), none breaks/);
  assert.match(out.innerHTML, /still works if the .+ train is up to .+ later than predicted|is not enough/);
});

test('next chance scope is explicit in both the board row and story', () => {
  const b = Object.create(Board.prototype); b.state = { t: 0, mode: 'live' }; b.hooks = {};
  const m = { ...warning, next: { dep: 300, to: 'End', live: false } };
  assert.match(b.row(m, 'soon'), /next: .+ \(timetable\)/);
  assert.match(b.proof(m, 348), /Next train to .+ \(timetable, no prediction yet\)/);
});

test('opened warning puts the story and holds before the compact matched graph, then lanes and Cypher', () => {
  const b = Object.create(Board.prototype); b.state = { t: 0, mode: 'live' }; b.hooks = {};
  const html = b.proof(warning, 348);
  const order = ['class="story"', 'class="hold"', 'What Relate matched', 'class="proof"', 'The query for this graph', 'The Cypher query that found it'];
  for (let i = 1; i < order.length; i++) assert.ok(html.indexOf(order[i]) > html.indexOf(order[i - 1]));
});

test('hold results name every duration and a later reader can still open the matched graph', async () => {
  const { list, rows, listeners } = boardDOM();
  const seconds = [];
  const b = new Board(list, { hover() {}, select() {}, path: () => null,
    hold: async (m, secs) => { seconds.push(secs); return { saved: [], broken: [], cohort: 4, before: 1, after: 1, at: 0, ms: 1 }; } });
  b.render({ t: 0, mode: 'live', upcoming: [warning], happened: [] });
  listeners.click({ target: { closest: (s) => s === '.row-main' ? { closest: () => rows.get('a|b') } : null } });
  const out = {}, li = { dataset: { key: 'a|b' }, querySelector: () => out };
  for (const secs of [30, 60, 120]) {
    await b.runHold({ closest: () => li, dataset: { hold: String(secs) } });
    assert.match(out.innerHTML, /checked the 4 connections/);
    assert.match(out.innerHTML, /0 become possible/);
  }
  assert.deepEqual(seconds, [30, 60, 120]);
  assert.match(rows.get('a|b').more.innerHTML, /What Relate matched/);
});


test('refresh reuses row and button identities and keeps an opened hold result', () => {
  const { list } = boardDOM();
  const b = new Board(list, { hover() {}, select() {}, path: () => null });
  b.render({ t: 0, mode: 'live', upcoming: [warning], happened: [] });
  const row = list.querySelector('.row'), button = row.querySelector('.row-main');
  b.toggle('a|b');
  list.querySelector('.hold-out').textContent = 'Hold result stays';
  b.render({ t: 31, mode: 'live', upcoming: [{ ...warning }], happened: [] });
  assert.equal(list.querySelector('.row'), row);
  assert.equal(row.querySelector('.row-main'), button);
  assert.equal(row.querySelector('.hold-out').textContent, 'Hold result stays');
});

test('230 warnings mount a window, reuse nodes after scrolling, and keep the opened proof', () => {
  const { list } = boardDOM();
  const b = new Board(list, { hover() {}, select() {}, path: () => null });
  const upcoming = Array.from({ length: 230 }, (_, i) => ({ ...warning, ta: `a${i}`, rd: 300 + i }));
  b.render({ t: 0, mode: 'live', upcoming, happened: [] });
  const first = list.querySelector('.row');
  assert.ok(list.querySelectorAll('.row').length < 35);
  assert.equal(b.byKey.size, 230);
  b.toggle('a0|b');
  list.scrollTop = 12000;
  b.renderWindow();
  assert.ok(list.querySelectorAll('.row').length < 35);
  assert.equal(list.querySelector('[data-key="a0|b"]'), first);
  assert.ok(first.querySelector('.hold-out'));
  list.scrollTop = 0; b.renderWindow();
  assert.equal(list.querySelector('.row'), first);
});

test('a row changes section without losing its node or moving the viewport anchor', () => {
  const { list } = boardDOM();
  const b = new Board(list, { hover() {}, select() {}, path: () => null });
  b.render({ t: 0, mode: 'live', upcoming: [warning], happened: [] });
  const row = list.querySelector('.row');
  const oldY = b.anchor.y;
  b.render({ t: 250, mode: 'live', upcoming: [], happened: [{ ...warning, outcome: 'came true' }] });
  assert.equal(list.querySelector('.row'), row);
  assert.equal(row.dataset.state, 'missed');
  assert.equal(b.anchor.y - list.scrollTop, oldY);
});

test('a warning may appear in both upcoming and history while a long walk is in progress', () => {
  const { list } = boardDOM();
  const b = new Board(list, { hover() {}, select() {}, path: () => null });
  b.render({ t: 120, mode: 'live', upcoming: [warning], happened: [{ ...warning, outcome: 'came true' }] });
  assert.equal(list.querySelectorAll('.row').length, 2);
});

test('closing the queue stops scheduling further comparisons and warnings never build it', async () => {
  const { list, listeners } = boardDOM();
  let finish, comparisons = 0;
  const b = new Board(list, { hover() {}, select() {}, path: () => null,
    hold: () => { comparisons++; return new Promise((resolve) => { finish = resolve; }); } });
  b.render({ t: 0, mode: 'live', upcoming: [warning], happened: [] });
  assert.equal(comparisons, 0);
  const view = (value) => listeners.click({ target: { closest: (s) => s === '[data-view]' ? { dataset: { view: value } } : null } });
  view('queue');
  assert.equal(comparisons, 1);
  view('warnings'); finish({ saved: [], broken: [], cohort: 1, at: 0 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(comparisons, 1);
  assert.equal(b.decisions.size, 0);
});
