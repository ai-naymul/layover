import { test } from 'node:test';
import assert from 'node:assert/strict';
import { counts, horizon } from '../../eval/policy.mjs';
test('policy precision separates disputed and unknown; recall keeps unshown planned misses', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'].map((ta) => ({ ta, tb: 'x' }));
  const truth = new Map(rows.map((r, i) => [`${r.ta}|x`, { outcome: ['came true', 'false alarm', 'disputed', 'unknown', 'came true'][i] }]));
  assert.deepEqual(counts(rows.slice(0, 4), rows, truth), {
    warnings: 4, tp: 1, fp: 1, disputed: 1, unknown: 1, precision: .5, missed: 2, found: 1, recall: .5,
  });
  assert.deepEqual([1, 180, 181, 600, 601, 1200].map(horizon), ['0 to 3', '0 to 3', '3 to 10', '3 to 10', '10 to 20', '10 to 20']);
});
