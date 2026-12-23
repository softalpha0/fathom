// The reference check's batches must depend on the seed alone. These values were computed once and are pinned:
// if this test fails on some Node version, OS or CI runner, that runtime produces different random batches from the
// same seed, and its "N of N batches matched" is not comparable with the recorded one.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DEFAULT_SEED, checkedFills, fingerprint, planRun, rng, shuffle } from './plan.ts';

const TOP = 520n; // as in FathomReference.ts

void describe('Reference plan: the same seed gives the same batches everywhere', function () {
  void it('pins the plan for the default seed (10 and 100 batches)', function () {
    const p100 = planRun(DEFAULT_SEED, 100, TOP);
    const p10 = planRun(DEFAULT_SEED, 10, TOP);
    assert.equal(fingerprint(p100), 'c784331384610de381078066500777e3b44ff220156c83bde829232c40abc829');
    assert.equal(fingerprint(p10), 'ec205c36a8e6be80e95dafbf85e4a1f6fc7e19cf044d4f34e2d8d91fb99fce15');
    assert.equal(checkedFills(p10), 48, 'pnpm test: fills compared over 10 batches');
    assert.equal(checkedFills(p100), 578, 'pnpm test:reference: fills compared over 100 batches');
  });

  void it('a shorter run is the start of a longer one', function () {
    const p100 = planRun(DEFAULT_SEED, 100, TOP);
    const p10 = planRun(DEFAULT_SEED, 10, TOP);
    assert.deepEqual(p100.batches.slice(0, 10), p10.batches);
    assert.deepEqual(p100.deposits, p10.deposits);
  });

  void it('shuffle draws a fixed number of values and keeps every element', function () {
    const rand = rng(1);
    const out = shuffle([0, 1, 2, 3, 4, 5, 6, 7], rand);
    assert.deepEqual(
      [...out].sort((a, b) => a - b),
      [0, 1, 2, 3, 4, 5, 6, 7],
    );
    // 7 draws for 8 elements: the next value equals the 8th value of a fresh generator.
    const fresh = rng(1);
    for (let i = 0; i < 7; i++) fresh();
    assert.equal(rand(), fresh());
  });
});
