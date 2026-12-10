import { test } from 'node:test';
import assert from 'node:assert/strict';
globalThis.document = { createElement: () => ({ getContext: () => ({ measureText: (s) => ({ width: s.length * 7 }) }) }) };
globalThis.ResizeObserver = class { observe() {} };
globalThis.CSS = { escape: (s) => s };
globalThis.matchMedia = () => ({ matches: true });
const { Board } = await import('../src/board.js');

// A small DOM surface exercising the installed delegated listeners, real render,
// expand, and asynchronous matched-path handler, rather than calling toggle alone.
function boardDOM() {
  const listeners = {}, rows = new Map();
  const list = { closest: () => null, addEventListener: (name, fn) => { listeners[name] = fn; },
    getBoundingClientRect: () => ({ top: 0 }), scrollBy() {},
    querySelector: (selector) => rows.get(selector.match(/data-key="([^"]+)"/)?.[1]),
    set innerHTML(html) {
      this.html = html; rows.clear();
      for (const [, k] of html.matchAll(/<li class="row" data-key="([^"]+)"/g)) {
        const host = { isConnected: true, clientWidth: 340, innerHTML: '' };
        const more = { clientWidth: 340, querySelector: () => host };
        const li = { dataset: { key: k }, clientWidth: 364,
          classList: { add: (name) => { li[name] = true; } },
          querySelector: () => more, getBoundingClientRect: () => ({ top: 0 }) };
        rows.set(k, Object.assign(li, { more, host }));
      }
    },
  };
  return { list, rows, listeners };
}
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
  assert.match(b.proof(m, 348), /close call: in the test about 6 in 10/);
  assert.match(b.row(m, 'soon'), /close call: in the test about 6 in 10/);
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
