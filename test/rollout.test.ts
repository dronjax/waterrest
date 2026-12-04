import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../src/engine.ts';
import { recommend } from '../src/conventions.ts';
import { playOut, sampleWorld } from '../src/rollout.ts';

test('sampled worlds keep everything the viewer can see', () => {
  const g = createGame({ numPlayers: 3, seed: 7 });
  let x = 1;
  const w = sampleWorld(g, 0, () => ((x = (x * 16807) % 2147483647) / 2147483647));
  for (const p of [1, 2]) for (const o of g.hands[p]!) assert.deepEqual(w.cards[o], g.cards[o]);
  const ids = (s: typeof g) => [...s.hands[0]!, ...s.drawPile].map((o) => `${s.cards[o]!.suit}${s.cards[o]!.rank}`).sort();
  assert.deepEqual(ids(w), ids(g), 'same cards, just re-dealt');
});

test('playing out ranks moves, and the opening best move holds up', () => {
  const g = createGame({ numPlayers: 3, seed: 3 });
  const top = recommend(g).slice(0, 3);
  const r = playOut(g, top, { samples: 3, depth: 3 });
  assert.equal(r.length, 3);
  assert.ok(r[0]!.value >= r[2]!.value);
  assert.ok(r.every((x) => x.strikes >= 0));
});
