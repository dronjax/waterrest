/**
 * Lookahead search on top of the convention bot.
 *
 * The conventions still decide what every clue means and give each seat its candidate moves.
 * Search only chooses between the bot's top few moves: it guesses the cards the current player
 * can't see (their own hand and the deck), plays each candidate forward with every seat using
 * the convention bot, and keeps the move with the best average outcome.
 *
 * It never peeks: the guessed hands come from what the player knows (clues and conventions) and
 * which cards are still unseen.
 */
import { applyAction, copiesOf, score, seededRandom } from './engine.ts';
import { actionKey, analyzeGame, cardCandidates, recommend, type ScoredMove } from './conventions.ts';
import type { Action, GameState, SuitId, Rank } from './types.ts';

export interface SearchOptions {
  /** How many of the bot's top moves to compare. */
  candidates?: number;
  /** How many guessed worlds to play each candidate in. */
  samples?: number;
  /** How many turns to play forward (the game end if it comes first). */
  depth?: number;
  /** Seed for the guesses, so a position always gets the same answer. */
  seed?: number;
  /** Skip the search when the bot's top move leads the next by at least this much. */
  margin?: number;
  /** Only overrule the bot's own pick when lookahead says another move is better by this much. */
  delta?: number;
}

type Id = { suit: SuitId; rank: Rank };
const DUTY = new Set(['bridge', 'self-bridge', 'blind-play', 'gentleman', 'ladder']);
const key = (c: Id) => `${c.suit}${c.rank}`;

/** Highest score still reachable: each suit up to its first rank with no copy left. */
export function reachableScore(g: GameState): number {
  let total = 0;
  for (const suit of g.config.suits) {
    let r = g.stacks[suit] ?? 0;
    while (r < 5) {
      const next = (r + 1) as Rank;
      const gone = g.discardPile.filter((o) => g.cards[o]!.suit === suit && g.cards[o]!.rank === next).length;
      if (gone >= copiesOf(g.config, suit, next)) break;
      r = next;
    }
    total += r;
  }
  return total;
}

/** How good a position is: the score, plus part of what's still reachable, minus risk. */
export function evaluate(g: GameState): number {
  if (g.status === 'strikeout') return 0;
  const s = score(g);
  if (g.status !== 'ongoing') return s;
  // A strike costs more than its point: two put the whole game one mistake from zero.
  return 0.5 * s + 0.5 * reachableScore(g) + 0.15 * g.clueTokens - 2 * g.strikes - (g.strikes >= 2 ? 5 : 0);
}

/** A world consistent with what the current player knows: their hand and the deck re-dealt. */
export function determinize(state: GameState, rng: () => number): GameState {
  const me = state.currentPlayer;
  const hand = state.hands[me]!;
  const hidden = [...hand, ...state.drawPile];
  const pool = new Map<string, { id: Id; n: number }>();
  for (const o of hidden) {
    const c = state.cards[o]!;
    const e = pool.get(key(c));
    if (e) e.n++;
    else pool.set(key(c), { id: { suit: c.suit, rank: c.rank }, n: 1 });
  }
  const notes = analyzeGame(state, me);
  const options = hand.map((o) => {
    const conv = cardCandidates(state, o, me, notes).map((c) => c.id);
    const k = state.knowledge[o]!;
    const known = [...pool.values()].map((e) => e.id).filter((id) => k.possibleSuits.includes(id.suit) && k.possibleRanks.includes(id.rank));
    return { conv, known };
  });

  for (let attempt = 0; attempt < 60; attempt++) {
    const left = new Map([...pool].map(([k2, e]) => [k2, { id: e.id, n: e.n }]));
    const pick: Id[] = [];
    let ok = true;
    // Most constrained cards first.
    const order = hand.map((_, i) => i).sort((a, b) => options[a]!.known.length - options[b]!.known.length);
    for (const i of order) {
      // Trust the conventions most of the time, but not always: a reading can be wrong.
      const useConv = attempt < 40 && rng() < 0.85;
      const list = (useConv && options[i]!.conv.length > 0 ? options[i]!.conv : options[i]!.known).filter((id) => (left.get(key(id))?.n ?? 0) > 0);
      if (list.length === 0) { ok = false; break; }
      let total = 0;
      for (const id of list) total += left.get(key(id))!.n;
      let x = rng() * total;
      let chosen = list[list.length - 1]!;
      for (const id of list) { x -= left.get(key(id))!.n; if (x <= 0) { chosen = id; break; } }
      left.get(key(chosen))!.n--;
      pick[i] = chosen;
    }
    if (!ok) continue;
    const rest: Id[] = [];
    for (const e of left.values()) for (let j = 0; j < e.n; j++) rest.push(e.id);
    for (let j = rest.length - 1; j > 0; j--) { const r = Math.floor(rng() * (j + 1)); [rest[j], rest[r]] = [rest[r]!, rest[j]!]; }
    const world = structuredClone(state);
    hand.forEach((o, i) => { world.cards[o] = { ...world.cards[o]!, ...pick[i]! }; });
    state.drawPile.forEach((o, j) => { world.cards[o] = { ...world.cards[o]!, ...rest[j]! }; });
    return world;
  }
  return state; // couldn't find a consistent guess: fall back to the real position's shape
}

function rollout(g: GameState, depth: number): GameState {
  for (let t = 0; t < depth && g.status === 'ongoing'; t++) {
    const r = recommend(g)[0];
    if (!r) break;
    g = applyAction(g, r.action);
  }
  return g;
}

/** The bot's moves, re-ordered by lookahead among the top few. */
export function searchRecommend(state: GameState, opts: SearchOptions = {}): ScoredMove[] {
  const recs = recommend(state);
  const k = Math.min(opts.candidates ?? 4, recs.length);
  if (k <= 1) return recs;
  const margin = opts.margin ?? Infinity;
  if (recs[0]!.score - recs[1]!.score >= margin) return recs;
  // A move teammates are counting on (a bridge or blind play the conventions ask for) is never
  // overruled: skipping it would change how they read the clue, which rollouts get wrong.
  if (DUTY.has(recs[0]!.kind)) return recs;
  const top = recs.slice(0, k);
  // Always compare the best save and the best other clue too: the rules can rank a save too low
  // when they think it can wait (game 2: the rainbow 5 lost at move 16).
  for (const want of [(r: ScoredMove) => r.kind === 'save', (r: ScoredMove) => r.action.type === 'clue']) {
    const extra = recs.find((r) => want(r) && r.score > 0 && !top.includes(r));
    if (extra) top.push(extra);
  }
  const samples = opts.samples ?? 6;
  const depth = opts.depth ?? 2 * state.config.numPlayers;
  const rng = seededRandom((opts.seed ?? 1) * 7919 + state.turn * 104729 + state.config.numPlayers);
  const totals = top.map(() => 0);
  for (let s = 0; s < samples; s++) {
    const world = determinize(state, rng);
    top.forEach((r, i) => {
      let g: GameState;
      try { g = applyAction(world, r.action); } catch { totals[i]! += -100; return; }
      totals[i]! += evaluate(rollout(g, depth - 1));
    });
  }
  const delta = opts.delta ?? 1;
  const scored = top.map((r, i) => ({ r, v: totals[i]! / samples + (i === 0 ? delta : 0) }));
  scored.sort((a, b) => b.v - a.v || b.r.score - a.r.score);
  const best = scored[0]!;
  const out = scored.map(({ r, v }) => ({
    ...r,
    reason: r.reason + ` [lookahead ${v.toFixed(1)}]`,
  }));
  void best;
  return [...out, ...recs.slice(k)];
}

/** One move as the deep coach saw it, averaged over the guessed deals. */
export interface CoachLine {
  action: Action;
  /** The bot's rule-based read of the move, when it ranks it (null for a move it doesn't list). */
  rule: ScoredMove | null;
  /** Average position value after the lookahead (see evaluate). */
  value: number;
  /** Average points gained over the lookahead. */
  points: number;
  /** Average strikes added. */
  strikes: number;
  /** Share of deals that ended in a strikeout. */
  outs: number;
}
export interface CoachProgress { done: number; total: number }

/**
 * The deep coach: plays the bot's top moves, and any moves you add (the puzzle answer, your
 * move), forward in the same guessed deals, so the comparison is fair. A generator, so a page
 * can pause between steps and stay responsive: it yields progress and returns the lines,
 * best first.
 */
export function* deepCoach(state: GameState, extra: Action[] = [], opts: SearchOptions = {}): Generator<CoachProgress, CoachLine[]> {
  const recs = recommend(state);
  const picks: { action: Action; rule: ScoredMove | null }[] = [];
  const add = (action: Action) => {
    if (picks.some((p) => actionKey(p.action) === actionKey(action))) return;
    picks.push({ action, rule: recs.find((r) => actionKey(r.action) === actionKey(action)) ?? null });
  };
  for (const r of recs.slice(0, opts.candidates ?? 4)) add(r.action);
  for (const want of [(r: ScoredMove) => r.kind === 'save', (r: ScoredMove) => r.action.type === 'clue']) {
    const extraMove = recs.find((r) => want(r) && r.score > 0);
    if (extraMove) add(extraMove.action);
  }
  for (const a of extra) add(a);
  const samples = opts.samples ?? 12;
  const depth = opts.depth ?? 2 * state.config.numPlayers;
  const rng = seededRandom((opts.seed ?? 1) * 7919 + state.turn * 104729 + state.config.numPlayers);
  const sum = picks.map(() => ({ value: 0, points: 0, strikes: 0, outs: 0 }));
  const total = samples * picks.length;
  let done = 0;
  for (let s = 0; s < samples; s++) {
    const world = determinize(state, rng);
    for (let i = 0; i < picks.length; i++) {
      const t = sum[i]!;
      let g: GameState | null = null;
      try { g = applyAction(world, picks[i]!.action); } catch { g = null; }
      if (g) {
        g = rollout(g, depth - 1);
        t.value += evaluate(g);
        t.points += score(g) - score(world);
        t.strikes += g.strikes - world.strikes;
        if (g.status === 'strikeout') t.outs++;
      } else { t.value -= 100; }
      yield { done: ++done, total };
    }
  }
  return picks
    .map((p, i) => ({ ...p, value: sum[i]!.value / samples, points: sum[i]!.points / samples, strikes: sum[i]!.strikes / samples, outs: sum[i]!.outs / samples }))
    .sort((a, b) => b.value - a.value);
}
