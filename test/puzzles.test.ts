import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  actionKey,
  applyAction,
  checkAnswer,
  generatePuzzles,
  loadPuzzle,
  RAINBOW_VARIANT,
  recommend,
  renderPuzzle,
  validateAction,
  type Puzzle,
} from '../src/index.ts';

const puzzles = generatePuzzles({ count: 20, numPlayers: [2, 3, 4], startSeed: 100 });

test('generates the requested number of puzzles with unique ids', () => {
  assert.equal(puzzles.length, 20);
  assert.equal(new Set(puzzles.map((p) => p.id)).size, 20);
});

test('each puzzle rebuilds to a position where the viewer is to move', () => {
  for (const p of puzzles) {
    const s = loadPuzzle(p);
    assert.equal(s.status, 'ongoing', p.id);
    assert.equal(s.currentPlayer, p.viewer, p.id);
    assert.equal(p.log.length, p.actions.length, p.id);
    assert.ok(s.turn >= 2 * p.setup.numPlayers, `${p.id} is mid-game`);
  }
});

test('stored answers are legal, top-ranked and match a fresh analysis', () => {
  for (const p of puzzles) {
    const s = loadPuzzle(p);
    const fresh = recommend(s);
    assert.deepEqual(fresh.map((m) => actionKey(m.action)), p.ranking.map((m) => actionKey(m.action)), p.id);
    assert.ok(p.answers.length >= 1);
    for (const a of p.answers) {
      assert.equal(validateAction(s, a), null, p.id);
      assert.equal(checkAnswer(p, a).verdict, 'correct', p.id);
    }
    assert.equal(actionKey(p.answers[0]!), actionKey(p.ranking[0]!.action));
  }
});

test('the best move clearly beats every wrong move', () => {
  for (const p of puzzles) {
    const best = p.ranking[0]!.score;
    const keys = new Set(p.answers.map(actionKey));
    const wrong = p.ranking.find((m) => !keys.has(actionKey(m.action)));
    if (wrong) assert.ok(wrong.score <= best - 10, p.id);
    assert.ok(p.verified.length > 0);
  }
});

test('answer checking grades wrong moves', () => {
  const p = puzzles[0]!;
  const worst = p.ranking.at(-1)!;
  assert.notEqual(checkAnswer(p, worst.action).verdict, 'correct');
  assert.throws(() => checkAnswer(p, { type: 'play', cardOrder: 9999 }), /illegal/);
});

test('puzzles survive a JSON round trip', () => {
  const copy: Puzzle[] = JSON.parse(JSON.stringify(puzzles));
  for (const [i, p] of copy.entries()) {
    assert.deepEqual(loadPuzzle(p), loadPuzzle(puzzles[i]!));
  }
});

test('category caps keep the set varied', () => {
  const counts = new Map<string, number>();
  for (const p of puzzles) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
  assert.ok((counts.get('play') ?? 0) <= 3, 'known plays capped at 15%');
  assert.ok((counts.get('discard-chop') ?? 0) <= 3, 'chop discards capped at 15%');
  assert.ok(counts.size >= 3, 'at least three categories');
});

test('rainbow puzzles and the text preview', () => {
  const [p] = generatePuzzles({ count: 1, numPlayers: [3], config: RAINBOW_VARIANT, startSeed: 5 });
  assert.ok(p);
  assert.equal(p.setup.config.suits.length, 6);
  const text = renderPuzzle(p, { showAnswer: true });
  assert.match(text, /you are P\d/);
  assert.match(text, /✓/);
  const hidden = renderPuzzle(p);
  assert.doesNotMatch(hidden, /✓/);
});

test('each puzzle carries the real continuation, starting with an answer', () => {
  for (const p of puzzles) {
    assert.ok(p.future.length >= 1, p.id);
    assert.ok(p.future.length <= p.setup.numPlayers * 4, p.id);
    assert.equal(actionKey(p.future[0]!), actionKey(p.ranking[0]!.action), p.id);
    // The continuation replays legally from the puzzle position.
    let s = loadPuzzle(p);
    for (const a of p.future) {
      assert.equal(validateAction(s, a), null, p.id);
      s = applyAction(s, a);
    }
  }
});

test('shipped puzzles: the current bot still finds every answer', async () => {
  const { readFileSync } = await import('node:fs');
  const { recommend } = await import('../src/conventions.ts');
  const { actionKey } = await import('../src/conventions.ts');
  const { replay } = await import('../src/engine.ts');
  const all = JSON.parse(readFileSync(new URL('../app/puzzles.json', import.meta.url), 'utf8'));
  // A puzzle's history is the game as it was played (by people, or by the bot of the day), so it
  // stays fixed and codes and progress survive bot changes; the answer at the position is what
  // has to stay right. A spread keeps this quick; scripts in /tmp/audit.ts check them all.
  for (const p of all.filter((_: unknown, i: number) => i % 13 === 0)) {
    const top = actionKey(recommend(replay(p.setup, p.actions))[0]!.action);
    const ok = [...p.answers, ...(p.alsoGood ?? [])].map((a: unknown) => typeof a === 'string' ? a : actionKey(a as never));
    assert.ok(ok.includes(top), `${p.id}: the bot now plays ${top}, not the stored answer`);
  }
});

test('codes come from the position and archived positions rebuild exactly', async () => {
  const { readFileSync } = await import('node:fs');
  const { positionCode, encodeActions, decodeActions, puzzleFromArchive } = await import('../src/puzzles.ts');
  const { RAINBOW_VARIANT, replay } = await import('../src/engine.ts');
  const all = JSON.parse(readFileSync(new URL('../app/puzzles.json', import.meta.url), 'utf8'));
  const archive = JSON.parse(readFileSync(new URL('../app/archive.json', import.meta.url), 'utf8'));
  for (const p of all.filter((_: unknown, i: number) => i % 25 === 0)) {
    assert.equal(p.code, positionCode(p.id, p.actions), 'the code is the position');
    assert.deepEqual(decodeActions(encodeActions(p.actions)), p.actions);
    const e = archive[p.code];
    assert.ok(e, `${p.code} is archived`);
    const back = puzzleFromArchive(p.code, e, { rainbow: RAINBOW_VARIANT });
    assert.deepEqual(replay(back.setup, back.actions).hands, replay(p.setup, p.actions).hands, 'same position');
  }
});

test('WR-T48PE9: leave the clue to an idle in-between player; a visible non-connecting blind play is a bluff', async () => {
  const { readFileSync } = await import('node:fs');
  const { puzzleFromArchive, RAINBOW_VARIANT, replay, recommend, applyAction } = await import('../src/index.ts');
  const arc = JSON.parse(readFileSync(new URL('../app/archive.json', import.meta.url), 'utf8'));
  const p = puzzleFromArchive('WR-T48PE9', arc['WR-T48PE9'], { rainbow: RAINBOW_VARIANT });
  let g = replay(p.setup, p.actions.slice(0, 7));
  const top = recommend(g)[0]!;
  assert.equal(top.kind, 'discard-chop'); // P1 can clue P2's green 1 instead of losing the yellow 4
  g = applyAction(g, top.action);
  for (let k = 0; k < 3; k++) g = applyAction(g, recommend(g)[0]!.action);
  // P2's green 1 answered P1's 3 clue on the rainbow 3: P3 sees it didn't connect, so no blind play.
  assert.notEqual(recommend(g)[0]!.kind, 'bridge-play');
  assert.equal(g.strikes, 0);
});

test('s5005: the receiver of a pending bridge does not re-clue the bridge card; 5 off chop at 8 clues is a stall', async () => {
  const { replay, recommend } = await import('../src/index.ts');
  const { readFileSync } = await import('node:fs');
  const old = JSON.parse(readFileSync(new URL('../app/archive.json', import.meta.url), 'utf8'))['WR-ST34X7'];
  const { puzzleFromArchive, RAINBOW_VARIANT } = await import('../src/index.ts');
  const p = puzzleFromArchive('WR-ST34X7', old, { rainbow: RAINBOW_VARIANT });
  const at8 = recommend(replay(p.setup, p.actions.slice(0, 7)))[0]!;
  assert.equal(at8.kind, 'stall');
  const at11 = recommend(replay(p.setup, p.actions.slice(0, 10)));
  // P0's newest yellow 1 is coming as the bridge for P2's yellow card: no clue for it.
  assert.ok(!at11.slice(0, 1).some((m) => m.kind === 'play-clue'));
});

test('g2 move 19: a 4 clue that pins a known blue as the blue 4 is a play clue, not a misread of the new red 4', async () => {
  const { replay, recommend, describeAction, RAINBOW_VARIANT } = await import('../src/index.ts');
  const { readFileSync } = await import('node:fs');
  const t = JSON.parse(readFileSync(new URL('../games/g2.json', import.meta.url), 'utf8'));
  const g = replay({ numPlayers: t.players, seed: t.seed, config: t.rainbow ? RAINBOW_VARIANT : undefined },
    t.moves.slice(0, 18).map((m: { action: unknown }) => m.action) as never);
  const top = recommend(g)[0]!;
  assert.equal(describeAction(g, top.action), 'Clue 4 to P2');
  assert.equal(top.kind, 'play-clue');
});

test("g2 move 21: gentleman's discard of the known blue 4; P0 then blind-plays its newest card", async () => {
  const { replay, recommend, applyAction, describeAction, RAINBOW_VARIANT } = await import('../src/index.ts');
  const { readFileSync } = await import('node:fs');
  const t = JSON.parse(readFileSync(new URL('../games/g2.json', import.meta.url), 'utf8'));
  const g = replay({ numPlayers: t.players, seed: t.seed, config: t.rainbow ? RAINBOW_VARIANT : undefined },
    t.moves.slice(0, 20).map((m: { action: unknown }) => m.action) as never);
  const top = recommend(g)[0]!;
  assert.equal(top.kind, 'gentleman');
  assert.equal(describeAction(g, top.action), 'Discard slot 5');
  const after = applyAction(g, top.action);
  const next = recommend(after)[0]!;
  assert.equal(describeAction(after, next.action), 'Play slot 1');
  assert.match(next.reason, /gentleman/);
});

test('shipped table puzzles: the bot still gives the puzzle answer at each position', async () => {
  const { readFileSync } = await import('node:fs');
  const { recommend, actionKey } = await import('../src/conventions.ts');
  const { replay } = await import('../src/index.ts');
  const all = JSON.parse(readFileSync(new URL('../app/puzzles.json', import.meta.url), 'utf8'));
  for (const p of all.filter((x: { verified?: string }) => /table game/.test(x.verified ?? ''))) {
    const g = replay(p.setup, p.actions);
    const top = actionKey(recommend(g)[0]!.action);
    assert.ok(p.answers.some((a: unknown) => actionKey(a as never) === top) || (p.alsoGood ?? []).includes(top), `${p.id}: the bot no longer plays the answer`);
  }
});
