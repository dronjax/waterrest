import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseRating, expected, rateAttempt, scoreOf, START_RATING, FLOOR } from '../src/index.ts';

test('puzzle base ratings follow difficulty', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(baseRating), [900, 1100, 1300, 1500, 1700]);
  assert.equal(baseRating(9), 1700);
});

test('expected score is symmetric and 50% for equal ratings', () => {
  assert.equal(expected(1500, 1500), 0.5);
  assert.ok(Math.abs(expected(1600, 1400) + expected(1400, 1600) - 1) < 1e-12);
  assert.ok(expected(1600, 1200) > 0.9);
});

test('solving a harder puzzle gains more than solving an easier one', () => {
  const me = { r: START_RATING, n: 0 };
  const hard = rateAttempt(me, { r: 1600, n: 0 }, 'correct');
  const easy = rateAttempt(me, { r: 900, n: 0 }, 'correct');
  assert.ok(hard.solverDelta > easy.solverDelta);
  assert.ok(hard.solverDelta > 30 && easy.solverDelta > 0);
  assert.ok(hard.puzzleDelta < 0, 'the puzzle loses rating when solved');
});

test('missing an easy puzzle costs more than missing a hard one', () => {
  const me = { r: 1400, n: 10 };
  const easy = rateAttempt(me, { r: 900, n: 5 }, 'mistake');
  const hard = rateAttempt(me, { r: 1800, n: 5 }, 'mistake');
  assert.ok(easy.solverDelta < hard.solverDelta);
  assert.ok(easy.puzzleDelta > 0, 'the puzzle gains rating when missed');
});

test('a playable move scores half, and counts update', () => {
  assert.equal(scoreOf('good'), 0.5);
  const r = rateAttempt({ r: 1200, n: 0 }, { r: 1200, n: 0 }, 'good');
  assert.equal(r.solverDelta, 0);
  assert.equal(r.solver.n, 1);
  assert.equal(r.puzzle.n, 1);
});

test('settled solvers and puzzles move less', () => {
  const fresh = rateAttempt({ r: 1200, n: 0 }, { r: 1200, n: 0 }, 'correct');
  const settled = rateAttempt({ r: 1200, n: 100 }, { r: 1200, n: 100 }, 'correct');
  assert.ok(Math.abs(settled.solverDelta) < Math.abs(fresh.solverDelta));
  assert.ok(Math.abs(settled.puzzleDelta) < Math.abs(fresh.puzzleDelta));
});

test('ratings never drop below the floor', () => {
  const r = rateAttempt({ r: FLOOR, n: 0 }, { r: 3000, n: 0 }, 'mistake');
  assert.equal(r.solver.r, FLOOR);
});
