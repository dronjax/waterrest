import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  actionKey,
  analyzeGame,
  cardName,
  cardCandidates,
  applyAction,
  buildDeck,
  createGame,
  defaultConfig,
  gradeAction,
  legalActions,
  RAINBOW_VARIANT,
  MULTICOLOR_VARIANT,
  readClue,
  exposedChop,
  heldByInference,
  recommend,
  replay,
  score,
  validateAction,
  type Action,
  type GameConfig,
  type GameState,
  type Rank,
  type SuitId,
} from '../src/index.ts';

type C = { suit: SuitId; rank: Rank };
const SUIT: Record<string, SuitId> = { r: 'red', y: 'yellow', g: 'green', b: 'blue', p: 'purple', m: 'rainbow' };
const c = (s: string): C => ({ suit: SUIT[s[0]!]!, rank: Number(s[1]) as Rank });

function deckWith(top: string[], config: Partial<GameConfig> = {}): C[] {
  const rest = buildDeck(defaultConfig(2, config));
  const head = top.map(c);
  for (const h of head) {
    const i = rest.findIndex((x) => x.suit === h.suit && x.rank === h.rank);
    if (i < 0) throw new Error(`no ${h.suit} ${h.rank} left`);
    rest.splice(i, 1);
  }
  return [...head, ...rest];
}

/** Hands are listed oldest card first, so the first card of each hand is its chop. */
function game(hands: string[][], config: Partial<GameConfig> = {}, tokens?: number): GameState {
  const g = createGame({ numPlayers: hands.length, deckOrder: deckWith(hands.flat(), config), config });
  return tokens === undefined ? g : { ...g, clueTokens: tokens };
}

const P0 = ['b2', 'b2', 'g4', 'y4', 'p3']; // orders 0-4; order 0 is the chop
const play = (cardOrder: number): Action => ({ type: 'play', cardOrder });
const discard = (cardOrder: number): Action => ({ type: 'discard', cardOrder });
const clue = (target: number, v: string | number): Action => ({
  type: 'clue',
  target,
  clue: typeof v === 'number' ? { kind: 'rank', rank: v as Rank } : { kind: 'suit', suit: v },
});
const find = (moves: ReturnType<typeof recommend>, a: Action) => moves.find((m) => actionKey(m.action) === actionKey(a))!;

test('rainbow: a sixth color with its own clue, one copy of each number', () => {
  const g = game([P0, ['m3', 'y3', 'g3', 'b3', 'p4']], RAINBOW_VARIANT);
  assert.equal(g.cards.length, 55);
  assert.equal(g.cards.filter((x) => x.suit === 'rainbow').length, 5);
  assert.match(validateAction(g, clue(1, 'red'))!, /touch at least one/, 'red does not touch rainbow');
  const after = applyAction(g, clue(1, 'rainbow'));
  const h = after.history[0]!;
  assert.ok(h.type === 'clue');
  assert.deepEqual(h.touched, [5]);
  assert.deepEqual(after.knowledge[5]!.possibleSuits, ['rainbow']);
  assert.ok(!after.knowledge[6]!.possibleSuits.includes('rainbow'));
});

test('multicolor variant: every color touches rainbow, and it is never named', () => {
  const g = game([P0, ['m3', 'y3', 'g3', 'b3', 'p4']], MULTICOLOR_VARIANT);
  assert.match(validateAction(g, clue(1, 'rainbow'))!, /cannot be named/);
  const after = applyAction(g, clue(1, 'red'));
  const h = after.history[0]!;
  assert.ok(h.type === 'clue');
  assert.deepEqual(h.touched, [5]);
  assert.deepEqual(after.knowledge[5]!.possibleSuits, ['red', 'rainbow']);
});

test('play clue: the best move clues a playable card', () => {
  const g = game([P0, ['y3', 'g3', 'b3', 'p4', 'r1']]); // player 1's newest (order 9) is red 1
  const [best] = recommend(g);
  assert.equal(best!.kind, 'play-clue');
  const after = applyAction(g, best!.action);
  const h = after.history.at(-1)!;
  assert.ok(h.type === 'clue' && h.touched.includes(9));

  // Player 1 then knows to play it.
  const [next] = recommend(after);
  assert.equal(next!.kind, 'play');
  assert.deepEqual(next!.action, play(9));
});

test('save: a number clue on a unique chop card', () => {
  const g = game([P0, ['y5', 'g3', 'b3', 'p4', 'y3']], {}, 6);
  const moves = recommend(g);
  assert.equal(moves[0]!.kind, 'save');
  assert.deepEqual(moves[0]!.action, clue(1, 5));
  assert.equal(moves[0]!.score, 90);
  // A color clue on that 5 would read as a play clue on an unplayable card.
  assert.equal(find(moves, clue(1, 'yellow')).kind, 'bad-clue');
});

test('save: the receiver holds a saved card instead of playing it', () => {
  let g = game([P0, ['y5', 'g3', 'b3', 'p4', 'y3']], {}, 6);
  g = applyAction(g, clue(1, 5));
  const moves = recommend(g);
  assert.notEqual(find(moves, play(5)).kind, 'play');
  assert.ok(moves[0]!.score > find(moves, play(5)).score);
});

test('save: a rainbow clue on a rainbow chop card is a save', () => {
  const g = game([P0, ['m3', 'y3', 'g3', 'b3', 'p4']], RAINBOW_VARIANT, 6);
  const moves = recommend(g);
  const rb = find(moves, clue(1, 'rainbow'));
  assert.equal(rb.kind, 'save');
  assert.equal(rb.score, 90);
  // A number clue doesn't save a rainbow card: the giver would have said rainbow.
  assert.notEqual(find(moves, clue(1, 3)).kind, 'save');
  assert.equal(find(moves, clue(1, 'red')), undefined, 'red touches nothing, so it is not a legal clue');
});

test('save: a 4 on the chop is never read as a rainbow 4 save', () => {
  const g = game([P0, ['b4', 'y3', 'g3', 'b3', 'p4']], RAINBOW_VARIANT, 6);
  const r = readClue(g, applyAction(g, clue(1, 4)), 1, { kind: 'rank', rank: 4 }, [0]);
  assert.ok(!r.allowed.some((id) => id.suit === 'rainbow' && id.rank === 4) || r.unclear);
  assert.notEqual(find(recommend(g), clue(1, 4)).kind, 'save');
  // 5s are still saved by number, rainbow 5 included.
  const g5 = game([P0, ['m5', 'y3', 'g3', 'b3', 'p4']], RAINBOW_VARIANT, 6);
  assert.equal(find(recommend(g5), clue(1, 5)).kind, 'save');
});

test('self-bridge: nobody else can start the bridge, so the receiver blind-plays their newest card', () => {
  // P1's chop is red 3; their newest is red 1. P2's newest is red 2.
  let g = game([P0, ['r3', 'g4', 'b4', 'p4', 'r1'], ['y4', 'b5', 'p4', 'p5', 'r2']], {}, 6);
  const r = readClue(g, applyAction(g, clue(1, 3)), 1, { kind: 'rank', rank: 3 }, [0]);
  assert.equal(r.selfBridge, true);
  assert.ok(r.allowed.some((id) => id.suit === 'red' && id.rank === 3));
  assert.equal(find(recommend(g), clue(1, 3)).kind, 'play-clue');
  // Three plays from one clue beats a single direct play clue.
  assert.ok(find(recommend(g), clue(1, 3)).score > 70);
  g = applyAction(g, clue(1, 3));
  for (let i = 0; i < 4; i++) g = applyAction(g, recommend(g)[0]!.action);
  assert.equal(g.stacks.red, 3, 'red 1 (self), red 2 (bridge), then red 3');
  assert.equal(g.strikes, 0);
});

test('discard management: a useful chop card with no visible copy is exposed', () => {
  // P1's chop is green 2 and nobody else shows one; P2's chop is yellow 4, which P0 also holds.
  const g = game([P0, ['g2', 'r4', 'b4', 'p4', 'r1'], ['y4', 'b5', 'p5', 'r3', 'g1']], {}, 6);
  assert.equal(exposedChop(g, 1), true);
  assert.equal(exposedChop(g, 2), false);
  // A play clue that touches the green 2 (P2 bridges the green 1) earns the protection bonus.
  assert.match(find(recommend(g), clue(1, 'green')).reason, /protects the green 2/);
});

test('own bridge: the receiver plays their own clued card first, then the newly clued one', () => {
  // P2 starts and clues P1's red 1; then P0 clues 2 on P1's chop, the red 2.
  const hands = [P0, ['r2', 'g4', 'b4', 'p4', 'r1'], ['y4', 'b5', 'p5', 'r3', 'y3']];
  let g = createGame({ numPlayers: 3, deckOrder: deckWith(hands.flat()), startingPlayer: 2 });
  g = applyAction(g, clue(1, 1));
  const m = find(recommend(g), clue(1, 2));
  assert.equal(m.kind, 'play-clue');
  assert.match(m.reason, /own clued red 1/);
  g = applyAction(g, clue(1, 2));
  g = applyAction(g, recommend(g)[0]!.action); // P1: red 1
  assert.equal(g.stacks.red, 1);
  // P1 plays the red 2 once nothing more urgent (like a save) comes first.
  for (let i = 0; i < 6 && g.stacks.red < 2; i++) g = applyAction(g, recommend(g)[0]!.action);
  assert.equal(g.stacks.red, 2);
  assert.equal(g.strikes, 0);
});

test('opening 1s: a 1 clue that touches a 1 already clued elsewhere is bad', () => {
  // P2 starts and clues P1's red 1. P0 sees P2 holds the other red 1.
  const hands = [P0, ['g4', 'b4', 'p4', 'y3', 'r1'], ['y4', 'b5', 'p5', 'r3', 'r1']];
  let g = createGame({ numPlayers: 3, deckOrder: deckWith(hands.flat()), startingPlayer: 2 });
  g = applyAction(g, clue(1, 1));
  assert.equal(find(recommend(g), clue(2, 1)).kind, 'bad-clue');
});

test('focus: a number clue on the chop focuses the chop only when it could be a save', () => {
  // A 2 touching the chop (yellow 2, not a last copy) and the newest card (red 2): a play clue on the newest.
  const g = game([P0, ['y2', 'g4', 'b4', 'p4', 'r2']], {}, 6);
  const r = readClue(g, applyAction(g, clue(1, 2)), 1, { kind: 'rank', rank: 2 }, [0]);
  assert.equal(r.focus, 9);
  assert.equal(r.meaning, 'play');
  // A 5 on the chop could be a save, so it focuses the chop.
  const g5 = game([P0, ['y5', 'g4', 'b4', 'p4', 'r5']], {}, 6);
  const r5 = readClue(g5, applyAction(g5, clue(1, 5)), 1, { kind: 'rank', rank: 5 }, [0]);
  assert.equal(r5.focus, 5);
});

test('a clue touching two copies of one card is marked down, and a duplicate chop is not exposed', () => {
  const g = game([P0, ['r1', 'g4', 'b4', 'p4', 'r1']], {}, 7);
  const red = find(recommend(g), clue(1, 'red'));
  assert.match(red.reason, /two copies/);
  assert.equal(exposedChop(g, 1), false, 'the other red 1 in the same hand covers it');
});

test('discard inference: a playable card let go means another copy is in my hand', () => {
  // P1 holds two red 1s. P0 clues P2 instead of protecting P1's chop, then P1 discards a red 1.
  let g = game([P0, ['r1', 'g4', 'b4', 'p4', 'r1'], ['y4', 'b5', 'p5', 'r3', 'y1']], {}, 7);
  g = applyAction(g, clue(2, 1)); // the yellow 1, not P2's chop
  g = applyAction(g, discard(5));
  assert.deepEqual(heldByInference(g, 1).map((x) => [x.suit, x.rank]), [['red', 1]]);
});

test('save: a rainbow clue on the chop saves it and protects other rainbow cards too', () => {
  const g = game([P0, ['m5', 'g4', 'b4', 'm3', 'p4']], RAINBOW_VARIANT, 6);
  const m = find(recommend(g), clue(1, 'rainbow'));
  assert.equal(m.kind, 'save');
  assert.match(m.reason, /also protects the rainbow 3/);
  assert.ok(m.score > find(recommend(g), clue(1, 5)).score);
});

test('after the opening, a second 1 touched with the focus is read as the same card', () => {
  // P1 holds two green 1s. P2 discards (cards cycle), then P0 clues 1 to P1.
  const hands = [P0, ['g1', 'y4', 'b4', 'p4', 'g1'], ['g3', 'b5', 'p5', 'r3', 'y3']];
  let g = game(hands);
  g = applyAction(g, clue(2, 'blue'));     // P0
  g = applyAction(g, clue(0, 'yellow'));   // P1
  g = applyAction(g, discard(10));         // P2: cards start cycling
  g = applyAction(g, clue(1, 1));          // P0: 1 to P1, both green 1s
  g = applyAction(g, play(9));             // P1 plays the focus, the newest green 1
  g = applyAction(g, clue(0, 'blue'));     // P2
  g = applyAction(g, clue(2, 'purple'));   // P0
  assert.equal(find(recommend(g), discard(5)).kind, 'discard-trash', 'the other green 1 is a copy');
  // Touching a different useful 1 that way would get it thrown away later.
  let h = game([P0, ['y1', 'y4', 'b4', 'p4', 'g1'], ['g3', 'b5', 'p5', 'r3', 'y3']]);
  h = applyAction(applyAction(applyAction(h, clue(2, 'blue')), clue(0, 'yellow')), discard(10));
  assert.equal(find(recommend(h), clue(1, 1)).kind, 'bad-clue');
});

test('a play clue that keeps the next player busy beats saving their chop right now', () => {
  // P1's chop is a yellow 5, and they hold two playable 1s: a 1 clue keeps them playing.
  const g = game([P0, ['y5', 'p3', 'g4', 'y1', 'b1']]);
  const one = find(recommend(g), clue(1, 1));
  assert.equal(one.kind, 'play-clue');
  assert.match(one.reason, /busy playing/);
  assert.ok(one.score > find(recommend(g), clue(1, 5)).score);
});

test('save: only when needed, not while the receiver has something else to do', () => {
  // P1's chop is a yellow 5, but P1 holds a playable red 1 clued: they won't discard yet.
  let g = game([P0, ['y5', 'g4', 'b4', 'p4', 'r1'], ['g3', 'b5', 'p5', 'r3', 'y3']]);
  g = applyAction(g, clue(1, 'red')); // P0
  g = applyAction(g, clue(0, 'blue')); // P1
  const save = find(recommend(g), clue(1, 5)); // P2
  assert.ok(save.score < 35, 'below a plain discard');
  assert.match(save.reason, /can wait/);
});

test('an urgent save comes before your own known 1s: the 1s keep, the 5 would not', () => {
  // P1's chop is a yellow 5 with nothing else to do; P0 holds two known 1s from the opening.
  let g = game([['r1', 'b2', 'y1', 'g4', 'p3'], ['y5', 'g3', 'b3', 'p4', 'y4'], ['g2', 'b4', 'p2', 'y2', 'b3']]);
  g = applyAction(g, clue(1, 3));   // P0
  g = applyAction(g, clue(0, 1));   // P1: P0's two 1s
  g = applyAction(g, clue(1, 4));   // P2
  assert.equal(recommend(g)[0]!.kind, 'save');
});

test('bluff: not when the blind card is already clued in another hand', () => {
  // P1 holds a clued purple 1; P3's newest card is another purple 1. A bluff from P2 would make
  // P3 play it: no new play, and P1's clued copy would become trash.
  let g = game([['b2', 'p3', 'g5', 'y5'], ['r3', 'g1', 'p1', 'r4'], ['r1', 'b1', 'r3', 'b1'], ['y1', 'b3', 'y4', 'p1']]);
  g = applyAction(g, clue(1, 1)); // P0: 1 to P1, green 1 and purple 1
  g = applyAction(g, play(5));    // P1 plays the chop-side green 1
  const m = find(recommend(g), clue(0, 'blue')); // P2
  assert.equal(m.kind, 'bad-clue');
  assert.match(m.reason, /already holds clued/);
});

test('what didn’t happen: the player before me could have saved my chop and didn’t', () => {
  let g = game([P0, ['y3', 'g3', 'b3', 'p4', 'r1'], ['g2', 'b4', 'p2', 'y2', 'r4']]);
  g = applyAction(g, clue(1, 'red'));    // P0
  g = applyAction(g, clue(2, 'green'));  // P1
  g = applyAction(g, clue(1, 'blue'));   // P2: clues P1 (not P1's chop), not a save for me
  const d = find(recommend(g), discard(0));
  assert.equal(d.kind, 'discard-chop');
  assert.match(d.reason, /could have saved it and didn.t/);
});

test('save: in multicolor, any color clue on a rainbow chop card is a save', () => {
  const g = game([P0, ['m3', 'y3', 'g3', 'b3', 'p4']], MULTICOLOR_VARIANT, 6);
  assert.equal(find(recommend(g), clue(1, 'red')).kind, 'save');
});

test('a color clue on a normal suit at the chop is still a play clue, not a save', () => {
  const g = game([P0, ['y5', 'g3', 'b3', 'p4', 'y3']], RAINBOW_VARIANT, 6);
  assert.notEqual(find(recommend(g), clue(1, 'yellow')).kind, 'save');
});

test('number clue on a non-unique chop card is a play clue', () => {
  const g = game([P0, ['r1', 'y3', 'g3', 'b3', 'p4']], {}, 6); // red 1 on chop
  const m = find(recommend(g), clue(1, 1));
  assert.equal(m.kind, 'play-clue');
});

test('focus: ties go to the newest card', () => {
  // Blue touches the blue 1 (chop) and the blue 4 (newest): same odds, so the 4 is the focus.
  const g = game([P0, ['b1', 'y3', 'g3', 'p4', 'b4']]);
  const after = applyAction(g, clue(1, 'blue'));
  const r = readClue(g, after, 1, { kind: 'suit', suit: 'blue' });
  assert.equal(r.focus, 9);
  const moves = recommend(g);
  assert.equal(find(moves, clue(1, 'blue')).kind, 'bad-clue');
  assert.equal(find(moves, clue(1, 1)).kind, 'play-clue');
});

test('bridge: the player holding the missing card plays their newest card', () => {
  // Player 1's newest is red 2; player 2's newest is red 1.
  let g = game([P0, ['y3', 'g3', 'b3', 'p4', 'r2'], ['g2', 'b4', 'p2', 'y2', 'r1']]);
  const redClue = find(recommend(g), clue(1, 'red'));
  assert.equal(redClue.kind, 'play-clue');
  assert.match(redClue.reason, /bridge the red 1/);
  g = applyAction(g, clue(1, 'red'));

  // Player 1 waits: the card could be the red 2, which needs the bridge first.
  const p1 = recommend(g);
  assert.equal(find(p1, play(9)).kind, 'too-early');
  g = applyAction(g, discard(5));

  // Player 2 can't see their own red 1, but nobody else shows one: it must be theirs.
  const [p2] = recommend(g);
  assert.equal(p2!.kind, 'bridge');
  assert.deepEqual(p2!.action, play(14));
  g = applyAction(g, play(14));
  assert.equal(g.stacks.red, 1);

  // Player 0 does something unrelated (re-touches the red card), then player 1 knows it's the 2.
  g = applyAction(g, clue(1, 'red'));
  const [again] = recommend(g);
  assert.equal(again!.kind, 'play');
  assert.deepEqual(again!.action, play(9));
  assert.equal(applyAction(g, play(9)).stacks.red, 2);
});

test('bridge: if another player shows the missing card, you are not the bridge', () => {
  // Player 3 shows red 1 as their newest card, so player 2 does not bridge.
  let g = game([
    ['b2', 'g4', 'y4', 'p3'],
    ['y3', 'g3', 'b3', 'r2'],
    ['g2', 'b4', 'p2', 'y2'],
    ['y1', 'b1', 'g1', 'r1'],
  ]);
  g = applyAction(g, clue(1, 'red'));
  g = applyAction(g, discard(4)); // player 1 discards their chop
  const moves = recommend(g);
  assert.ok(moves.every((m) => m.kind !== 'bridge'));
});

test('discard: with nothing useful to do, discard the chop', () => {
  const g = game([P0, ['y3', 'g3', 'b3', 'p4', 'y4']], {}, 3);
  const [best] = recommend(g);
  assert.equal(best!.kind, 'discard-chop');
  assert.deepEqual(best!.action, discard(0));
  assert.equal(find(recommend(g), discard(2)).kind, 'bad-discard');
});

test('every legal move gets a score', () => {
  const g = createGame({ numPlayers: 4, seed: 12 });
  assert.equal(recommend(g).length, legalActions(g).length);
});

test('grading a move', () => {
  const g = game([P0, ['y3', 'g3', 'b3', 'p4', 'r1']]);
  const best = recommend(g)[0]!;
  assert.equal(gradeAction(g, best.action).verdict, 'best');
  const blind = gradeAction(g, play(0));
  assert.equal(blind.verdict, 'mistake');
  assert.equal(blind.chosen.kind, 'blind-play');
  assert.throws(() => gradeAction(g, discard(0)), /illegal/);
});

test('self-play: the convention bot plays sensible games', () => {
  const results: Array<{ score: number; strikes: number; status: string }> = [];
  for (const [numPlayers, variant] of [
    [2, {}],
    [3, {}],
    [4, {}],
    [3, RAINBOW_VARIANT],
  ] as const) {
    for (let seed = 1; seed <= 15; seed++) {
      let g = createGame({ numPlayers, seed, config: variant });
      while (g.status === 'ongoing') g = applyAction(g, recommend(g)[0]!.action);
      results.push({ score: score(g), strikes: g.strikes, status: g.status });
    }
  }
  const avg = results.reduce((n, r) => n + r.score, 0) / results.length;
  const strikeouts = results.filter((r) => r.status === 'strikeout').length;
  console.log(`self-play: ${results.length} games, average ${avg.toFixed(1)}, strikeouts ${strikeouts}`);
  assert.ok(strikeouts <= 2, `too many strikeouts: ${strikeouts}`);
  assert.ok(avg >= 17, `average score too low: ${avg}`);
});

test('reverse: the receiver waits for a possible bridge, then plays once it is declined', () => {
  // Player 1's newest is red 1 (a direct play). Player 2's newest is also a red 1,
  // so from player 1's seat the card could be a red 2 waiting on player 2.
  let g = game([P0, ['y3', 'g3', 'b3', 'p4', 'r1'], ['g2', 'b4', 'p2', 'y2', 'r1']]);
  g = applyAction(g, clue(1, 'red'));
  assert.equal(find(recommend(g), play(9)).kind, 'too-early', 'player 1 waits and sees');
  g = applyAction(g, discard(5));

  // Player 2 sees that player 1's card is a red 1 already: no bridge.
  assert.ok(recommend(g).every((m) => m.kind !== 'bridge'));
  g = applyAction(g, clue(0, 'yellow'));
  g = applyAction(g, discard(0));

  // Player 2 had their turn and didn't bridge, so player 1's card is the red 1.
  const [best] = recommend(g);
  assert.equal(best!.kind, 'play');
  assert.deepEqual(best!.action, play(9));
  assert.equal(applyAction(g, play(9)).stacks.red, 1);
});

test('bluff: the next player blind-plays, and the receiver holds a one-away card', () => {
  // Player 1 (right after the giver) has a playable blue 1 as their newest card.
  // Player 2's newest is a red 2, and nobody shows a red 1.
  let g = game([P0, ['y3', 'g3', 'b3', 'p4', 'b1'], ['g2', 'b4', 'p2', 'y2', 'r2']]);
  const bluff = find(recommend(g), clue(2, 'red'));
  assert.equal(bluff.kind, 'bluff-clue');
  assert.match(bluff.reason, /blind-play their newest card \(the blue 1\)/);
  g = applyAction(g, clue(2, 'red'));

  // Player 1 can't tell a bluff from a bridge: they blind-play their newest card.
  const [seat] = recommend(g);
  assert.equal(seat!.kind, 'bridge');
  assert.deepEqual(seat!.action, play(9));
  assert.match(seat!.reason, /may also be a bluff/);
  g = applyAction(g, play(9));
  assert.equal(g.stacks.blue, 1);

  // The blue 1 doesn't connect to a red card, so player 2 reads a bluff: the card is one away.
  const p2 = recommend(g);
  assert.notEqual(find(p2, play(14)).kind, 'play');
  const notes = analyzeGame(g);
  assert.deepEqual(
    cardCandidates(g, 14, 2, notes).map((x) => `${x.id.suit} ${x.id.rank}`),
    ['red 2'],
  );
  g = applyAction(g, p2[0]!.action);

  // Nobody else tries to bridge the red 2 afterwards.
  assert.ok(recommend(g).every((m) => m.kind !== 'bridge'));
});

test('bluff: only the player right after the giver can be bluffed', () => {
  // 4 players. Player 3's newest is a red 2 (one away) and nobody shows a red 1.
  // Player 2's newest is a playable blue 1, but player 1 sits right after the
  // giver, and their newest (a yellow 4) isn't playable: no bluff is possible.
  const g = game([
    ['b2', 'g4', 'y4', 'p3'],
    ['y3', 'g3', 'b3', 'y4'],
    ['g2', 'b4', 'p2', 'b1'],
    ['g3', 'y3', 'p4', 'r2'],
  ]);
  const red = find(recommend(g), clue(3, 'red'));
  assert.notEqual(red.kind, 'bluff-clue');
  assert.ok(red.score < 0);

  // Swap in a playable card for player 1 and the same clue becomes a bluff.
  const g2 = game([
    ['b2', 'g4', 'y4', 'p3'],
    ['y3', 'g3', 'b3', 'g1'],
    ['g2', 'b4', 'p2', 'b1'],
    ['g3', 'y3', 'p4', 'r2'],
  ]);
  const bluff = find(recommend(g2), clue(3, 'red'));
  assert.equal(bluff.kind, 'bluff-clue');
  assert.match(bluff.reason, /player 1 will blind-play/);
});

test('opening, several known 1s: play the one nearest the chop first', () => {
  // Player 0 holds red 1 on the chop (order 0) and yellow 1 in the middle (order 2).
  let g = game([['r1', 'b2', 'y1', 'g4', 'p3'], ['y3', 'g3', 'b3', 'p4', 'y4']]);
  g = applyAction(g, clue(1, 3));
  g = applyAction(g, clue(0, 1)); // touches both 1s
  const [best] = recommend(g);
  assert.equal(best!.kind, 'play');
  assert.deepEqual(best!.action, play(0), 'the chop-side 1 goes first');
  assert.match(best!.reason, /nearest your chop/);
  assert.ok(find(recommend(g), play(2)).score < best!.score, 'the newer 1 comes second');
});

test('clued 1s stay known playable after another copy of one suit is played', () => {
  // Player 1 is clued 1 on three cards; then a green 1 elsewhere is played. Their 1s can't be green now.
  let g = game([['b2', 'g4', 'y4', 'g1', 'p3'], ['y3', 'r1', 'b1', 'p4', 'y1'], ['g2', 'b4', 'p2', 'y2', 'b3']]);
  g = applyAction(g, clue(1, 1));   // P0 clues 1 to P1: touches red 1, blue 1, yellow 1 (and the chop)
  g = applyAction(g, clue(0, 1));   // P1 clues 1 to P0: the green 1
  g = applyAction(g, discard(10));  // P2 discards
  g = applyAction(g, play(3));      // P0 plays green 1
  const p1 = recommend(g);
  // (A clue that keeps the next player off an exposed chop may come first; the 1s still read as known plays.)
  assert.ok(p1.some((m) => m.kind === 'play' && /Known playable/.test(m.reason)), 'P1 knows its 1s are playable');
});

test('once cards cycle, known 1s go back to newest first', () => {
  let g = game([['r1', 'b2', 'y1', 'g4', 'p3'], ['y3', 'g3', 'b3', 'p4', 'y4']]);
  g = applyAction(g, clue(1, 3));
  g = applyAction(g, discard(5));   // the first discard: cards are cycling now
  g = applyAction(g, clue(1, 4));
  g = applyAction(g, clue(0, 1));   // touches both 1s
  const [best] = recommend(g);
  assert.equal(best!.kind, 'play');
  assert.deepEqual(best!.action, play(2), 'newest first after the opening');
  assert.doesNotMatch(best!.reason, /nearest your chop/);
});

test('once cards cycle, only the focus of a 1 clue is promised playable', () => {
  // After a discard, P1 clues 1 to P0 touching a yellow 1 (chop) and a red 1 (newer, the focus:
  // not a save, so ties go to the newest). The yellow 1 is already played, so the other 1 could be dead.
  let g = game([['y1', 'b2', 'r1', 'g4', 'p3'], ['y3', 'g3', 'b3', 'p4', 'y4'], ['y1', 'g2', 'b4', 'p2', 'r3']]);
  g = applyAction(g, clue(2, 1));   // P0 clues 1 to P2 (their yellow 1)
  g = applyAction(g, discard(5));   // P1 discards: cards are cycling
  g = applyAction(g, play(10));     // P2 plays yellow 1
  g = applyAction(g, clue(1, 3));   // P0 clues
  g = applyAction(g, clue(0, 1));   // P1 clues 1 to P0
  g = applyAction(g, clue(1, 4));   // P2 clues
  const moves = recommend(g);
  assert.equal(find(moves, play(2)).kind, 'play', 'the focus (newest) is promised');
  assert.notEqual(find(moves, play(0)).kind, 'play', 'the other 1 is not');
});

test('fix clue: a teammate who would play a dead duplicate gets fixed by the last seat before them', () => {
  // P0 clues 1 to P1 (their green 1). P1 clues green to P2 (P2's green 1), not knowing their own 1
  // is green too; P2 plays it. P1 now reads its 1 as a live 1 and would strike: P0 fixes it.
  let g = game([['b2', 'g4', 'y4', 'p3', 'r4'], ['y3', 'g1', 'b4', 'p4', 'r3'], ['r2', 'b3', 'p2', 'g1', 'y2']]);
  g = applyAction(g, clue(1, 1));
  g = applyAction(g, clue(2, 'green'));
  g = applyAction(g, play(13));
  const [best] = recommend(g);
  assert.equal(best!.action.type, 'clue');
  assert.equal((best!.action as { target: number }).target, 1);
  assert.match(best!.reason, /fixes player 1's read of their green 1/);
});

test('g3 table: same-clue chain and layered bridge from a number clue', async () => {
  const { readFileSync } = await import('node:fs');
  const t = JSON.parse(readFileSync('games/g3.json', 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action);
  const at = (i: number) => replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, i));
  // Move 1: green to P4's green 3 and green 2, with P1's newest green 1 as the bridge: a real play clue.
  assert.equal(find(recommend(at(0)), acts[0]).kind, 'play-clue');
  // Moves 37 and 42: P1 holds the layers for P3's 4 on P2's red 4 (red 2, then red 3).
  for (const i of [36, 41]) {
    const best = recommend(at(i))[0]!;
    assert.equal(actionKey(best.action), actionKey(acts[i]), `move ${i + 1}`);
    assert.match(best.reason, /^Layered bridge/);
  }
});

test('g3 table: a repeat clue turns a save into a play, and its bridge', async () => {
  const { readFileSync } = await import('node:fs');
  const t = JSON.parse(readFileSync('games/g3.json', 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action);
  const at = (i: number) => replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, i));
  // Move 56: P3 repeated P1's rainbow save on P4's rainbow 4. P0 sees the rainbow 3 in P3's hand
  // and no rainbow 2 anywhere: blind-play the newest card.
  const m56 = recommend(at(55))[0]!;
  assert.equal(actionKey(m56.action), actionKey(acts[55]));
  assert.equal(m56.kind, 'bridge');
  // Move 57: P1 sees the rainbow 3 in P3's (the repeat giver's) hand, so it doesn't blind-play.
  assert.notEqual(recommend(at(56))[0]!.kind, 'bridge');
});

test('g3 table move 54: the end-game repeat gamble', async () => {
  const { readFileSync } = await import('node:fs');
  const t = JSON.parse(readFileSync('games/g3.json', 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action);
  // P3 sees the rainbow 2 as P0's newest and no rainbow 3 anywhere: it's in P3's hand or the
  // 2-card deck. Near the end, repeating the rainbow save on P4's rainbow 4 is worth the gamble.
  const best = recommend(replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, 53)))[0]!;
  assert.equal(actionKey(best.action), actionKey(acts[53]));
  assert.match(best.reason, /50% odds/);
});

test('g4 table: a long chain that the receiver finishes, and good touch against clued cards', () => {
  const acts = [{"type":"clue","target":2,"clue":{"kind":"rank","rank":1}},{"type":"clue","target":3,"clue":{"kind":"suit","suit":"yellow"}},{"type":"play","cardOrder":8},{"type":"discard","cardOrder":14},{"type":"clue","target":1,"clue":{"kind":"rank","rank":2}},{"type":"clue","target":2,"clue":{"kind":"rank","rank":2}},{"type":"clue","target":0,"clue":{"kind":"rank","rank":5}},{"type":"play","cardOrder":17},{"type":"clue","target":3,"clue":{"kind":"rank","rank":2}}] as Action[];
  const at = (i: number) => replay({ numPlayers: 4, seed: 401, config: RAINBOW_VARIANT }, acts.slice(0, i));
  const g = at(10);
  // Move 7: 5 to P0's green 5. Green 1 (P3's newest), green 2 (P1's clued), green 3 (P1's
  // newest), green 4 (P0's own newest): every seat reads it as the green 5.
  assert.deepEqual(cardCandidates(g, 3, 0, analyzeGame(g, 0), [0]).map((x) => `${x.id.suit} ${x.id.rank}`), ['green 5']);
  for (const seat of [1, 3]) {
    const note = analyzeGame(g, seat).get(3)!;
    assert.deepEqual(note.allowed.map((x) => `${x.suit} ${x.rank}`), ['green 5'], `P${seat}`);
    assert.equal(note.unclear, false);
  }
  // P3's newest yellow (yellow clue, move 2) can't be the yellow 1: P2's 1 was clued first.
  const p3 = cardCandidates(g, 15, 3, analyzeGame(g, 3), [3]).map((x) => `${x.id.suit} ${x.id.rank}`);
  assert.ok(!p3.includes('yellow 1'), p3.join(','));
  // P2 sees P3's yellows need only the yellow 1, and its 1 is the only clued card that could
  // be it (prompts before finesses): it's the yellow 1.
  assert.deepEqual(cardCandidates(g, 9, 2, analyzeGame(g, 2), [2]).map((x) => `${x.id.suit} ${x.id.rank}`), ['yellow 1']);
  // Once it's played, P3's focus yellow still isn't the (now dead) yellow 1.
  const after = applyAction(applyAction(g, { type: 'play', cardOrder: 4 }), { type: 'play', cardOrder: 9 });
  const p3b = cardCandidates(after, 15, 3, analyzeGame(after, 3), [3]).map((x) => `${x.id.suit} ${x.id.rank}`);
  assert.ok(!p3b.includes('yellow 1'), p3b.join(','));
  // Table move 13: 4 to P3 pins the yellow focus as the 4. The clue promised the 3, and P3's
  // other touched yellow is the only card that can be it.
  let m = applyAction(after, { type: 'play', cardOrder: 12 });
  assert.ok(recommend(m).some((x) => actionKey(x.action) === actionKey({ type: 'clue', target: 3, clue: { kind: 'rank', rank: 4 } }) && x.kind === 'play-clue'));
  m = applyAction(m, { type: 'clue', target: 3, clue: { kind: 'rank', rank: 4 } });
  assert.deepEqual(cardCandidates(m, 13, 3, analyzeGame(m, 3), [3]).map((x) => `${x.id.suit} ${x.id.rank}`), ['yellow 3']);
  // Played forward: P1's green 2, then its newest green 3, then P0 self-bridges the green 4.
  let s = applyAction(g, { type: 'play', cardOrder: 4 });
  for (let k = 0; k < 8; k++) s = applyAction(s, recommend(s)[0]!.action);
  assert.equal(s.stacks.green, 4);
  assert.equal(s.strikes, 0);
});

test('g4 table turn 31: a re-touch that makes a clued card known playable counts as a play', () => {
  const acts = [{"type":"clue","target":2,"clue":{"kind":"rank","rank":1}},{"type":"clue","target":3,"clue":{"kind":"suit","suit":"yellow"}},{"type":"play","cardOrder":8},{"type":"discard","cardOrder":14},{"type":"clue","target":1,"clue":{"kind":"rank","rank":2}},{"type":"clue","target":2,"clue":{"kind":"rank","rank":2}},{"type":"clue","target":0,"clue":{"kind":"rank","rank":5}},{"type":"play","cardOrder":17},{"type":"clue","target":3,"clue":{"kind":"rank","rank":2}},{"type":"play","cardOrder":4},{"type":"play","cardOrder":9},{"type":"play","cardOrder":12},{"type":"clue","target":3,"clue":{"kind":"rank","rank":4}},{"type":"play","cardOrder":7},{"type":"clue","target":0,"clue":{"kind":"suit","suit":"purple"}},{"type":"play","cardOrder":21},{"type":"play","cardOrder":2},{"type":"clue","target":3,"clue":{"kind":"suit","suit":"yellow"}},{"type":"play","cardOrder":11},{"type":"play","cardOrder":13},{"type":"play","cardOrder":3},{"type":"discard","cardOrder":5},{"type":"clue","target":3,"clue":{"kind":"suit","suit":"red"}},{"type":"play","cardOrder":15},{"type":"play","cardOrder":1},{"type":"play","cardOrder":28},{"type":"clue","target":1,"clue":{"kind":"suit","suit":"red"}},{"type":"play","cardOrder":26},{"type":"discard","cardOrder":0},{"type":"play","cardOrder":19}] as Action[];
  const g = replay({ numPlayers: 4, seed: 401, config: RAINBOW_VARIANT }, acts);
  const four = recommend(g).find((x) => actionKey(x.action) === actionKey({ type: 'clue', target: 1, clue: { kind: 'rank', rank: 4 } }))!;
  // P1's clued red 4 becomes known playable: an extra play, and the second blue 4 still reads
  // as a live rainbow 4, so it just waits in hand.
  assert.match(four.reason, /red 4 they already hold is playable now/);
  assert.match(four.reason, /sit in hand until someone fixes it/);
  assert.ok(four.score >= 68, String(four.score));
});

const g4 = JSON.parse(readFileSync(new URL('./fixtures/g4.json', import.meta.url), 'utf8')) as { players: number; seed: number; actions: Action[] };
const g4At = (n: number) => replay({ numPlayers: g4.players, seed: g4.seed, config: RAINBOW_VARIANT }, g4.actions.slice(0, n));

test('g4 turn 38: a bluffed card is one away, and good touch pins the purple beside it', () => {
  const g = g4At(38);
  const notes = analyzeGame(g, 2);
  const read = (o: number) => cardCandidates(g, o, 2, notes, [2]).map((c) => cardName(c.id));
  // P3's purple clue made P0 blind-play: the focus is the purple 4, not the dead purple 1,
  // and P1's later purple on P3's purple 3 leaves the 5 for the other purple.
  assert.deepEqual(read(25), ['purple 4']);
  assert.deepEqual(read(20), ['purple 5']);
});

test('g4 turn 38: an unsaved chop is a chop discard, not known trash', () => {
  const g = g4At(38);
  const d = recommend(g).find((x) => x.action.type === 'discard' && x.action.cardOrder === 16)!;
  // P1 could have saved it and didn't, so it isn't a last copy, but it could still be the rainbow 1.
  assert.equal(d.kind, 'discard-chop');
});

test("g4 turn 38: no re-clue for a teammate who already knows their play", () => {
  const g = g4At(38);
  // P1 sees P2's purple 4, which P2 knows by convention, so P1 already knows their blue 4 plays.
  const blue = recommend(g).find((x) => actionKey(x.action) === actionKey({ type: 'clue', target: 1, clue: { kind: 'suit', suit: 'blue' } }))!;
  assert.ok(blue.score < 30, String(blue.score));
});

test('g4 turn 34: on the last clue, a distant last-copy save beats a play clue', () => {
  const g = g4At(34);
  const recs = recommend(g);
  assert.equal(actionKey(recs[0]!.action), actionKey({ type: 'clue', target: 0, clue: { kind: 'suit', suit: 'rainbow' } }));
  assert.match(recs[0]!.reason, /last clue/);
});

test('g4 turn 37: a clue that would pin a clued card to the wrong play is bad', () => {
  const g = g4At(37);
  const four = recommend(g).find((x) => actionKey(x.action) === actionKey({ type: 'clue', target: 2, clue: { kind: 'rank', rank: 4 } }))!;
  assert.equal(four.kind, 'bad-clue');
  assert.doesNotMatch(four.reason, /purple 3/);
});

test('g4 turn 52: a positional discard points at the rainbow 5, and it follows the card', () => {
  const g = g4At(52);
  const best = recommend(g)[0]!;
  assert.equal(best.kind, 'positional');
  assert.equal(actionKey(best.action), actionKey({ type: 'discard', cardOrder: 47 }));
  // Five turns later the rainbow 5 has shifted to slot 2, and P1 plays it.
  const later = recommend(g4At(57))[0]!;
  assert.equal(actionKey(later.action), actionKey({ type: 'play', cardOrder: 42 }));
  assert.match(later.reason, /Positional discard/);
});

test('g4 turn 22: red to P1 is known by their turn once nobody bridges it', () => {
  const red = recommend(g4At(22)).find((x) => actionKey(x.action) === actionKey({ type: 'clue', target: 1, clue: { kind: 'suit', suit: 'red' } }))!;
  assert.match(red.reason, /once the players before them pass without bridging/);
  assert.ok(red.score >= 60, String(red.score));
});

test('g4 turn 8: 4 to P3 is a fix (their yellow 4 reads as the yellow 2), not a fill-in', () => {
  const recs = recommend(g4At(8));
  assert.equal(actionKey(recs[0]!.action), actionKey({ type: 'clue', target: 3, clue: { kind: 'rank', rank: 4 } }));
  const two = recs.find((x) => actionKey(x.action) === actionKey({ type: 'clue', target: 3, clue: { kind: 'rank', rank: 2 } }))!;
  assert.equal(two.kind, 'play-clue');
});

test('g4 bot playout from turn 10: an owed bridge beats a trash clue', () => {
  let g = g4At(10);
  while (g.history.length < 26) g = applyAction(g, recommend(g)[0]!.action);
  assert.equal(recommend(g)[0]!.kind, 'bridge');
});

const botTo = (seed: number, turn: number) => {
  let g = createGame({ numPlayers: 4, seed, config: RAINBOW_VARIANT });
  while (g.history.length < turn) g = applyAction(g, recommend(g)[0]!.action);
  return g;
};

test('sarcastic discard: throw a clued copy away so the teammate keeps their newest copy', () => {
  // Self-play position: shifts when the bot changes; find a new one with a scan for kind 'sarcastic'.
  const g = botTo(217, 15);
  const best = recommend(g)[0]!;
  assert.equal(best.kind, 'sarcastic');
  assert.match(best.reason, /player 1 holds the other purple 4 as their newest card/);
  // P1 then reads their newest card from that moment as the purple 4.
  const after = applyAction(g, best.action);
  const x = after.hands[1]!.find((o) => after.cards[o]!.suit === 'purple' && after.cards[o]!.rank === 4 && !after.knowledge[o]!.clued)!;
  assert.deepEqual(cardCandidates(after, x, 1, analyzeGame(after, 1), [1]).map((c) => cardName(c.id)), ['purple 4']);
});

test('scream discard: with no clues, a non-chop discard tells the next player to keep their chop', () => {
  // Self-play position: shifts when the bot changes; find a new one with a scan for kind 'scream'.
  const g = botTo(421, 50);
  const best = recommend(g)[0]!;
  assert.equal(best.kind, 'scream');
  assert.match(best.reason, /rainbow 5 on player 3's chop/);
  // P3 reads it: their chop is kept, the next oldest card is the discard.
  const after = applyAction(g, best.action);
  const chop = after.hands[3]!.filter((o) => !after.knowledge[o]!.clued).at(-1)!;
  const d = recommend(after).find((m) => m.action.type === 'discard' && m.action.cardOrder === chop)!;
  assert.equal(d.kind, 'bad-discard');
  assert.match(d.reason, /scream discard told you/);
});

test('g3 move 34: a layer that a later clue marks in hand is played from there, not blind', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g3.json', import.meta.url), 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action) as Action[];
  const setup = { numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT };
  let g = replay(setup, acts.slice(0, 34));
  // Bot line after the table's 4 to P2: P1 blind-plays the red 2, then P4 clues 3 on P1's red 3.
  for (let k = 0; k < 7; k++) g = applyAction(g, recommend(g)[0]!.action);
  const top = recommend(g)[0]!;
  assert.equal(g.currentPlayer, 1);
  assert.equal(top.action.type, 'play');
  assert.equal(cardName(g.cards[(top.action as { cardOrder: number }).cardOrder]!), 'red 3');
});

test('g3 move 52: a play clue on a chop that was never in danger is not called a save', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g3.json', import.meta.url), 'utf8'));
  const g = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, t.moves.slice(0, 51).map((m: { action: Action }) => m.action));
  const four = recommend(g).find((x) => actionKey(x.action) === actionKey({ type: 'clue', target: 4, clue: { kind: 'rank', rank: 4 } }))!;
  assert.match(four.reason, /protected too/);
  assert.doesNotMatch(four.reason, /saves/);
});

test('a clued 1 is dead once every 1 it could be is played, even if it might be the rainbow 1 by clues alone', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g2.json', import.meta.url), 'utf8'));
  const g = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, t.moves.slice(0, 27).map((m: { action: Action }) => m.action));
  // g2 move 28: P0 throws away its clued purple 1, as the table did.
  const d = recommend(g).find((x) => actionKey(x.action) === actionKey(t.moves[27].action))!;
  assert.equal(d.kind, 'discard-trash');
});

test('g4 move 2: a two-clue plan on a run in the wrong order, and the fix comes before P3 acts', () => {
  const g = g4At(1);
  const yellow = recommend(g).find((x) => actionKey(x.action) === actionKey(g4.actions[1]!))!;
  assert.equal(yellow.kind, 'play-clue');
  assert.match(yellow.reason, /two-clue plan/);
  let s = applyAction(g, g4.actions[1]!);
  for (let k = 0; k < 2; k++) s = applyAction(s, recommend(s)[0]!.action);
  // P0 fixes P3's read before P3 can play the yellow 4 as the 2.
  assert.equal(actionKey(recommend(s)[0]!.action), actionKey({ type: 'clue', target: 3, clue: { kind: 'rank', rank: 2 } }));
});

test('no fix for a misread the receiver never reaches: busy first, playable by their next turn (g2 move 48)', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g2.json', import.meta.url), 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action);
  // P0 reads its green 5 as the purple 5, but must save P1's last green 3 first, and green reaches 4
  // before P0 moves again: P2 discards, as the table did.
  const g = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, 47));
  const top = recommend(g)[0]!;
  assert.equal(actionKey(top.action), actionKey(acts[47]));
  assert.match(top.reason, /no fix needed/);
  // A real fix is still given when the card never becomes playable in time (g2 move 15).
  const g15 = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, 14));
  assert.match(recommend(g15)[0]!.reason, /fixes player 1's read/);
});

test('a trash card may bomb instead of a fix when no strike is spent and clues are short (g2 move 40)', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g2.json', import.meta.url), 'utf8'));
  const g = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, t.moves.slice(0, 39).map((m: { action: Action }) => m.action));
  const recs = recommend(g);
  assert.ok(!recs.some((m) => /fixes player 1's read/.test(m.reason)));
  assert.match(recs[0]!.reason, /cheaper than a fix clue/);
});

test('good touch still holds after a sibling plays: a later-playable card off the focus (g4 move 51)', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g4.json', import.meta.url), 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action);
  // A purple clue at purple 2 touched P2's purple 4 and purple 5. With the 4 played, the other is
  // the 5 (not the dead 1): it only became playable as the stack climbed.
  const g = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, 50));
  assert.equal(actionKey(recommend(g)[0]!.action), actionKey(acts[50]));
});

test('a self-bridge blind play shows which chain the clue meant (g1 move 17)', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g1.json', import.meta.url), 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action);
  // P0's 3 could be the yellow 3 or the green 3; its blind play was the green 2, so it's the green 3.
  const g = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, 16));
  assert.equal(actionKey(recommend(g)[0]!.action), actionKey(acts[16]));
});

test('a self-bridge clue matches the suit of the bridge, not a separately clued play (g1 move 7)', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g1.json', import.meta.url), 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action);
  // 3 to P0 at green 1, yellow 0: the green 3 after P0's own green 2, not the yellow 3 after
  // P3's clued yellow 1 (an independent play) and then P0's newest.
  const g = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, 7));
  const notes = analyzeGame(g, 0);
  assert.deepEqual(notes.get(2)!.allowed.map((a) => `${a.suit} ${a.rank}`), ['green 3']);
});

test('a two-clue plan that also saves a chop no single clue can save beats a known play (g2 move 12)', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g2.json', import.meta.url), 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action);
  // P1's chop is the yellow 3 and P1 would discard it next; a 3 clue would make P1 play the green 3,
  // and yellow touches the 4 too (in the wrong order). Yellow anyway: the fix comes later.
  const g = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, 11));
  const top = recommend(g)[0]!;
  assert.equal(actionKey(top.action), actionKey(acts[11]));
  assert.match(top.reason, /saves the yellow 3/);
});

test('a delay is a free fix: the run clue that also saves the chop, and the holder waits a turn (g2 moves 32-33)', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g2.json', import.meta.url), 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action);
  // P1 clues purple to P0: saves the purple 3 on chop and marks the purple 4, read in the wrong
  // order; P2 holds its known purple 2 a turn, which tells P0 the leading purple isn't the 3.
  const g = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, 31));
  const top = recommend(g)[0]!;
  assert.equal(actionKey(top.action), actionKey(acts[31]));
  assert.match(top.reason, /No fix clue needed/);
  const g2 = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, 32));
  const recs = recommend(g2);
  assert.ok(recs[0]!.action.type !== 'play');
  assert.ok(!recs.some((m) => /fixes player 0's read/.test(m.reason) && m.score > recs[0]!.score - 1));
});

test('a giver sees every card of a long chain in place: a play clue the receiver finishes with its newest (g4 move 7)', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g4.json', import.meta.url), 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action);
  // 5 to P0's green 5: green 1 P3's owed newest, 2 P1's clued, 3 P1's newest, 4 P0's own newest.
  const g = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, 6));
  const m = recommend(g).find((x) => actionKey(x.action) === actionKey(acts[6]))!;
  assert.ok(m.score >= 80, `${m.score} ${m.reason}`);
});

test('endgame: a second copy redistributes the play when the clued holder has another play first (g1 move 56)', () => {
  const t = JSON.parse(readFileSync(new URL('../games/g1.json', import.meta.url), 'utf8'));
  const acts = t.moves.map((m: { action: Action }) => m.action);
  // Red to P2's red 4 while P1 (clued red 4) plays its rainbow 5 first; P0's newest red 3 bridges.
  const g = replay({ numPlayers: t.players, seed: t.seed, config: RAINBOW_VARIANT }, acts.slice(0, 55));
  const top = recommend(g)[0]!;
  assert.equal(actionKey(top.action), actionKey(acts[55]));
  assert.match(top.reason, /spreads the plays/);
});

test('4p seed 402 turn 1: the next player\'s playable chop comes before a clue that can wait', () => {
  const g = createGame({ numPlayers: 4, seed: 402 });
  const best = recommend(g)[0]!;
  assert.equal(best.action.type, 'clue');
  assert.equal((best.action as { target: number }).target, 1);
  assert.match(best.reason, /can wait: the players before them see it too/);
});

test('3p seed 5010 turns 21-22: discard the spare clued blue 4 so the next player can save the blue 5 (and show the blue 4)', () => {
  let g = createGame({ numPlayers: 3, seed: 5010 });
  while (g.history.length < 20) g = applyAction(g, recommend(g)[0]!.action);
  const d = recommend(g)[0]!;
  assert.equal(d.action.type, 'discard');
  assert.match(d.reason, /nobody can save the blue 5 on player 1's chop/);
  g = applyAction(g, d.action);
  const c = recommend(g)[0]!;
  assert.deepEqual(c.action, { type: 'clue', target: 1, clue: { kind: 'suit', suit: 'blue' } });
});

test('3p seed 5020 turn 26: no trash clue for someone who already knows they hold trash', () => {
  let g = createGame({ numPlayers: 3, seed: 5020 });
  while (g.history.length < 25) g = applyAction(g, recommend(g)[0]!.action);
  assert.notEqual(recommend(g)[0]!.kind, 'trash-clue');
});

test('3p seed 5037 turn 4: a clue that moves the next chop onto a last copy loses to one that marks it', () => {
  // The opening as the bot used to play it (1 to P2 first), then the position at turn 4.
  let g = createGame({ numPlayers: 3, seed: 5037 });
  for (const a of [{ type: 'clue', target: 2, clue: { kind: 'rank', rank: 1 } }, { type: 'discard', cardOrder: 5 }, { type: 'play', cardOrder: 14 }] as const) g = applyAction(g, a as never);
  const best = recommend(g)[0]!;
  assert.deepEqual(best.action, { type: 'clue', target: 1, clue: { kind: 'rank', rank: 5 } });
});

test('3p seed 5037 turn 1: keep the next player off a useful chop before a clue the others can give', () => {
  const g = createGame({ numPlayers: 3, seed: 5037 });
  const best = recommend(g)[0]!;
  assert.deepEqual(best.action, { type: 'clue', target: 1, clue: { kind: 'suit', suit: 'yellow' } });
  assert.equal(recommend(applyAction(g, best.action))[0]!.action.type, 'clue');
});

test('4p rainbow seed 4004: a blind play for an earlier self-finesse is not read as a bluff answer to a later clue', async () => {
  const { readFileSync } = await import('node:fs');
  const P = JSON.parse(readFileSync(new URL('../app/puzzles.json', import.meta.url), 'utf8')).find((p: { code: string }) => p.code === 'WR-S79M8Q');
  let g = createGame({ ...P.setup });
  for (const a of P.actions.slice(0, 10)) g = applyAction(g, a);
  const o = g.hands[2]![3]!;
  assert.deepEqual(cardCandidates(g, o, 2, analyzeGame(g, 2), [2]).map((c) => cardName(c.id)), ['green 2']);
});

test('WR-S79M8Q turn 1: no chop save for a next player busy with a clue of their own; a colour beats a 1 clue on the same card', async () => {
  const { readFileSync } = await import('node:fs');
  const P = JSON.parse(readFileSync(new URL('../app/puzzles.json', import.meta.url), 'utf8')).find((p: { code: string }) => p.code === 'WR-S79M8Q');
  const best = recommend(createGame({ ...P.setup }))[0]!;
  assert.deepEqual(best.action, { type: 'clue', target: 3, clue: { kind: 'suit', suit: 'green' } });
});
