import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAction,
  buildDeck,
  createGame,
  defaultConfig,
  DEFAULT_SUITS,
  getPlayerView,
  IllegalActionError,
  isCritical,
  isTrash,
  legalActions,
  maxAchievableScore,
  pace,
  replay,
  score,
  validateAction,
  type Action,
  type GameState,
  type Rank,
  type SuitId,
} from '../src/index.ts';

type C = { suit: SuitId; rank: Rank };
const c = (s: string): C => {
  const suit = { r: 'red', y: 'yellow', g: 'green', b: 'blue', p: 'purple' }[s[0]!]!;
  return { suit, rank: Number(s[1]) as Rank };
};

/** A full valid deck with the given cards on top, in order. */
function deckWith(top: string[], suits: SuitId[] = DEFAULT_SUITS): C[] {
  const rest = buildDeck(defaultConfig(2, { suits }));
  const head = top.map(c);
  for (const h of head) {
    const i = rest.findIndex((x) => x.suit === h.suit && x.rank === h.rank);
    if (i < 0) throw new Error(`no ${h.suit}${h.rank} left`);
    rest.splice(i, 1);
  }
  return [...head, ...rest];
}

// 2 players, hand size 5: player 0 is dealt orders 0-4, player 1 orders 5-9.
// Slot 0 holds the newest card, so player 0's hand is [4,3,2,1,0].
function twoPlayer(top: string[]): GameState {
  return createGame({ numPlayers: 2, deckOrder: deckWith(top) });
}

const play = (cardOrder: number): Action => ({ type: 'play', cardOrder });
const discard = (cardOrder: number): Action => ({ type: 'discard', cardOrder });
const rankClue = (target: number, rank: Rank): Action => ({ type: 'clue', target, clue: { kind: 'rank', rank } });
const suitClue = (target: number, suit: SuitId): Action => ({ type: 'clue', target, clue: { kind: 'suit', suit } });

test('setup: deck size, hand sizes, tokens', () => {
  const g2 = createGame({ numPlayers: 2, seed: 1 });
  assert.equal(g2.cards.length, 50);
  assert.deepEqual(g2.hands.map((h) => h.length), [5, 5]);
  assert.equal(g2.drawPile.length, 40);
  assert.equal(g2.clueTokens, 8);
  assert.equal(g2.strikes, 0);

  const g4 = createGame({ numPlayers: 4, seed: 1 });
  assert.deepEqual(g4.hands.map((h) => h.length), [4, 4, 4, 4]);
  assert.equal(g4.drawPile.length, 34);

  assert.throws(() => createGame({ numPlayers: 1, seed: 1 }));
  assert.throws(() => createGame({ numPlayers: 6, seed: 1 }));
});

test('setup: the same seed gives the same deck', () => {
  const a = createGame({ numPlayers: 3, seed: 42 });
  const b = createGame({ numPlayers: 3, seed: 42 });
  const d = createGame({ numPlayers: 3, seed: 43 });
  assert.deepEqual(a.cards, b.cards);
  assert.notDeepEqual(a.cards, d.cards);
});

test('setup: invalid deck orders are rejected', () => {
  const good = deckWith([]);
  assert.throws(() => createGame({ numPlayers: 2, deckOrder: good.slice(1) }), /expected 50/);
  const extraFive = [...good.slice(1), c('r5')]; // two red 5s
  assert.throws(() => createGame({ numPlayers: 2, deckOrder: extraFive }), /invalid or extra/);
});

test('setup: newest card is in slot 0', () => {
  const g = twoPlayer([]);
  assert.deepEqual(g.hands[0], [4, 3, 2, 1, 0]);
  assert.deepEqual(g.hands[1], [9, 8, 7, 6, 5]);
});

test('play: a playable card goes on its stack and a new card is drawn', () => {
  const g = applyAction(twoPlayer(['r1']), play(0));
  assert.equal(g.stacks.red, 1);
  assert.equal(g.strikes, 0);
  assert.deepEqual(g.hands[0], [10, 4, 3, 2, 1]);
  assert.equal(g.drawPile.length, 39);
  assert.equal(g.currentPlayer, 1);
  assert.equal(g.turn, 1);
  const h = g.history[0]!;
  assert.ok(h.type === 'play' && h.success && h.slot === 4 && h.drew === 10);
});

test('play: a misplay costs a strike and goes to the discard pile', () => {
  const g = applyAction(twoPlayer(['r2']), play(0));
  assert.equal(g.stacks.red, 0);
  assert.equal(g.strikes, 1);
  assert.deepEqual(g.discardPile, [0]);
  assert.equal(g.clueTokens, 8, 'a misplay does not give a clue back');
});

test('discard: illegal with full clue tokens, otherwise gains a token', () => {
  let g = twoPlayer(['r1']);
  assert.match(validateAction(g, discard(0))!, /clue tokens are full/);
  assert.throws(() => applyAction(g, discard(0)), IllegalActionError);

  g = applyAction(g, suitClue(1, 'red')); // player 1 holds r3 r3 r4 r4 r5
  assert.equal(g.clueTokens, 7);
  g = applyAction(g, discard(9));
  assert.equal(g.clueTokens, 8);
  assert.deepEqual(g.discardPile, [9]);
  assert.equal(g.hands[1]![0], 10);
});

test('clue: must target another player, must touch a card, costs a token', () => {
  const top = ['r1', 'r2', 'r3', 'r4', 'y1', /* p1: */ 'g1', 'g2', 'b3', 'b4', 'r5'];
  const g = twoPlayer(top);
  assert.match(validateAction(g, rankClue(0, 1 as Rank))!, /yourself/);
  assert.match(validateAction(g, suitClue(1, 'yellow'))!, /touch at least one/);
  assert.match(validateAction(g, rankClue(5, 1 as Rank))!, /no player/);
  assert.match(validateAction(g, suitClue(1, 'pink'))!, /unknown suit/);
  assert.match(validateAction(g, rankClue(1, 6 as Rank))!, /invalid rank/);

  const after = applyAction(g, suitClue(1, 'green'));
  assert.equal(after.clueTokens, 7);
  const h = after.history[0]!;
  assert.ok(h.type === 'clue');
  assert.deepEqual(h.touched.sort(), [5, 6]);
});

test('clue: updates positive and negative knowledge', () => {
  const top = ['r1', 'r2', 'r3', 'r4', 'y1', 'g1', 'g2', 'b3', 'b4', 'r5'];
  let g = applyAction(twoPlayer(top), suitClue(1, 'green'));
  g = applyAction(g, rankClue(0, 4 as Rank)); // player 1 clues player 0's 4
  const k = g.knowledge;
  // Player 1's hand after the green clue.
  assert.deepEqual(k[5]!.possibleSuits, ['green']);
  assert.ok(k[5]!.clued);
  assert.deepEqual(k[7]!.possibleSuits, ['red', 'yellow', 'blue', 'purple']);
  assert.ok(!k[7]!.clued);
  // Player 0's hand after the 4 clue.
  assert.deepEqual(k[3]!.possibleRanks, [4]);
  assert.deepEqual(k[3]!.touchedBy, [1]);
  assert.deepEqual(k[0]!.possibleRanks, [1, 2, 3, 5]);
});

test('clue: illegal with no tokens left', () => {
  const g = twoPlayer([]);
  const empty: GameState = { ...structuredClone(g), clueTokens: 0 };
  assert.match(validateAction(empty, rankClue(1, 1 as Rank))!, /no clue tokens/);
  assert.ok(legalActions(empty).every((a) => a.type !== 'clue'));
});

test('playing a 5 gives a clue token back, but never above the max', () => {
  // Red only: 10 cards. Player 0: r1 r2 r3 (orders 0-2), player 1: r4 r5 r1 (3-5).
  const deckOrder = ['r1', 'r2', 'r3', 'r4', 'r5', 'r1', 'r1', 'r2', 'r3', 'r4'].map(c);
  const setup = { numPlayers: 2, deckOrder, config: { suits: ['red'], handSize: 3 } };
  const actions: Action[] = [
    play(0), // r1
    rankClue(0, 2 as Rank),
    play(1), // r2
    rankClue(0, 3 as Rank),
    play(2), // r3
    play(3), // r4
    rankClue(1, 5 as Rank),
  ];
  const before5 = replay(setup, actions);
  assert.equal(before5.clueTokens, 5);
  const g = applyAction(before5, play(4)); // r5
  assert.equal(g.clueTokens, 6);
  assert.equal(g.status, 'perfect');
  assert.equal(score(g), 5);
  assert.deepEqual(legalActions(g), []);

  // At max tokens the 5 still plays, with no extra token.
  const full: GameState = { ...structuredClone(before5), clueTokens: 8 };
  assert.equal(applyAction(full, play(4)).clueTokens, 8);
});

test('three strikes end the game with a score of 0', () => {
  let g = twoPlayer(['r1', 'y1', 'r3', 'r4', 'r5' /* p1: */, 'g3', 'g4', 'g5', 'b3', 'b4']);
  g = applyAction(g, play(0)); // r1 ok
  g = applyAction(g, play(5)); // g3 strike 1
  g = applyAction(g, play(2)); // r3 strike 2
  assert.equal(g.status, 'ongoing');
  g = applyAction(g, play(6)); // g4 strike 3
  assert.equal(g.status, 'strikeout');
  assert.equal(score(g), 0);
  assert.match(validateAction(g, play(1))!, /game is over/);

  const lenient = { ...structuredClone(g), config: { ...g.config, strikeoutScoresZero: false } };
  assert.equal(score(lenient), 1);
});

test('final round: after the last card is drawn, each player gets one more turn', () => {
  for (const numPlayers of [2, 3, 4, 5]) {
    let g = createGame({ numPlayers, seed: 7 + numPlayers });
    let lastDrawActor: number | null = null;
    let actionsAfter = 0;
    const actorsAfter: number[] = [];
    while (g.status === 'ongoing') {
      const me = g.currentPlayer;
      const legal = legalActions(g);
      // Discard the oldest card when allowed; otherwise give any clue. Never strikes.
      const action = legal.find((a) => a.type === 'discard') ?? legal.find((a) => a.type === 'clue')!;
      const hadCards = g.drawPile.length;
      g = applyAction(g, action);
      if (lastDrawActor !== null) {
        actionsAfter++;
        actorsAfter.push(me);
      } else if (hadCards > 0 && g.drawPile.length === 0) {
        lastDrawActor = me;
        assert.equal(g.turnsLeft, numPlayers);
      }
    }
    assert.equal(g.status, 'deck-out');
    assert.equal(actionsAfter, numPlayers, `${numPlayers} players`);
    assert.equal(actorsAfter.at(-1), lastDrawActor, 'the player who drew last acts last');
  }
});

test('legalActions: every listed action validates, and nothing else is missed', () => {
  const g = createGame({ numPlayers: 3, seed: 99 });
  const legal = legalActions(g);
  for (const a of legal) assert.equal(validateAction(g, a), null);
  // Full tokens at the start: 5 plays, no discards, only clues that touch something.
  assert.equal(legal.filter((a) => a.type === 'play').length, 5);
  assert.equal(legal.filter((a) => a.type === 'discard').length, 0);
  const allClues = [1, 2].flatMap((t) => [
    ...DEFAULT_SUITS.map((s) => suitClue(t, s)),
    ...([1, 2, 3, 4, 5] as Rank[]).map((r) => rankClue(t, r)),
  ]);
  const legalClues = allClues.filter((a) => validateAction(g, a) === null);
  assert.equal(legal.filter((a) => a.type === 'clue').length, legalClues.length);
});

test('applyAction does not mutate the previous state', () => {
  const g = createGame({ numPlayers: 2, seed: 5 });
  const snapshot = structuredClone(g);
  applyAction(g, play(g.hands[0]![0]!));
  assert.deepEqual(g, snapshot);
});

test('random games always stay in a valid state', () => {
  for (let seed = 0; seed < 200; seed++) {
    const numPlayers = 2 + (seed % 4);
    let g = createGame({ numPlayers, seed });
    const rand = (n: number) => Math.floor(((seed * 9301 + g.turn * 49297) % 233280) / 233280 * n);
    while (g.status === 'ongoing') {
      const legal = legalActions(g);
      assert.ok(legal.length > 0, 'an ongoing game always has a legal move');
      g = applyAction(g, legal[rand(legal.length)]!);
      // Every card is in exactly one place.
      const placed = [...g.drawPile, ...g.discardPile, ...g.hands.flat()];
      const played = Object.values(g.stacks).reduce((a, b) => a + b, 0);
      assert.equal(placed.length + played, 50);
      assert.equal(new Set(placed).size, placed.length);
      assert.ok(g.clueTokens >= 0 && g.clueTokens <= 8);
      assert.ok(g.strikes <= 3);
    }
  }
});

test('player view hides only your own cards', () => {
  const g = createGame({ numPlayers: 3, seed: 3 });
  const v = getPlayerView(g, 1);
  assert.ok(v.hands[1]!.every((x) => x.card === null));
  assert.ok(v.hands[0]!.every((x) => x.card !== null));
  assert.ok(v.hands[2]!.every((x) => x.card !== null));
  assert.equal(v.drawPileSize, g.drawPile.length);
  assert.ok(!('drawPile' in v) && !('cards' in v));
});

test('analysis: trash, critical, max score and pace', () => {
  const base = createGame({ numPlayers: 2, seed: 11 });
  const g = structuredClone(base);
  g.stacks.red = 2;
  // Discard both blue 3s and one green 4.
  const find = (suit: string, rank: number, skip = 0) =>
    g.cards.filter((x) => x.suit === suit && x.rank === rank)[skip]!.order;
  g.discardPile = [find('blue', 3, 0), find('blue', 3, 1), find('green', 4)];

  assert.ok(isTrash(g, c('r1')), 'already played');
  assert.ok(isTrash(g, c('r2')));
  assert.ok(!isTrash(g, c('r3')));
  assert.ok(isTrash(g, c('b4')), 'blue 3s are gone');
  assert.ok(isCritical(g, c('g4')), 'last green 4');
  assert.ok(isCritical(g, c('y5')), 'every 5 is critical');
  assert.ok(!isCritical(g, c('b5')), 'unreachable 5 is trash, not critical');
  assert.equal(maxAchievableScore(g), 22);
  assert.equal(pace(g), 2 + 40 + 2 - 22);
});
