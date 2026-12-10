import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workerClient } from '../src/worker-client.js';

test('readers pass queued background forecasts, with only one request in flight', async () => {
  const sent = [], idle = [];
  const worker = { postMessage: (request) => sent.push(request) };
  const rpc = workerClient(worker, { defer: (fn) => idle.push(fn) });
  const finish = (result = []) => worker.onmessage({ data: { id: sent.at(-1).id, ok: true, result } });
  const f0 = rpc('forecast', 0, { background: true });
  const f1 = rpc('forecast', 1, { background: true });
  assert.equal(sent.length, 0, 'background yields before starting');
  const hold = rpc('hold', {}), words = rpc('words', {}), read = rpc('read', 'RETURN 1');
  assert.deepEqual(sent.map((r) => r.type), ['hold']);
  idle.shift()();
  assert.equal(sent.length, 1, 'no concurrent worker requests');
  finish(); finish(); finish();
  assert.deepEqual(sent.map((r) => r.type), ['hold', 'words', 'read']);
  idle.shift()();
  assert.equal(sent.at(-1).type, 'forecast');
  const during = rpc('hold', {});
  finish();
  assert.equal(sent.at(-1).type, 'hold', 'reader gets the slot after the running forecast');
  finish(); idle.shift()(); finish();
  await Promise.all([f0, f1, hold, words, read, during]);
});

test('playing or hiding pauses background work, including an already scheduled idle slot', async () => {
  const sent = [], idle = [];
  const worker = { postMessage: (request) => sent.push(request) };
  const rpc = workerClient(worker, { defer: (fn) => idle.push(fn) });
  const work = rpc('forecast', 1, { background: true });
  rpc.setBackgroundPaused(true);
  idle.shift()();
  assert.equal(sent.length, 0);
  const reader = rpc('path', {});
  assert.equal(sent[0].type, 'path');
  worker.onmessage({ data: { id: sent[0].id, ok: true, result: {} } });
  assert.equal(idle.length, 0);
  rpc.setBackgroundPaused(false);
  idle.shift()();
  assert.equal(sent[1].type, 'forecast');
  worker.onmessage({ data: { id: sent[1].id, ok: true, result: [] } });
  await Promise.all([work, reader]);
});
