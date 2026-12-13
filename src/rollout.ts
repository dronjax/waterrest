// Rule 6, checked by playing it out: compare a few candidate moves by simulating the
// game forward with the convention bots. The mover can't see their own cards, so each
// playout deals them (and the deck) a random set of cards consistent with what they know.

import { applyAction, isPlayable, score } from './engine.ts';
import { maxAchievableScore } from './analysis.ts';
import { actionKey, analyzeGame, bridgeDuty, cardCandidates, recommend } from './conventions.ts';
import type { ScoredMove } from './conventions.ts';
import type { Action, Card, GameState } from './types.ts';

export interface PlayedOut {
  action: Action;
  /** Average value over the playouts: plays made, last copies kept, strikes and clues. */
  value: number;
  /** Average extra points scored during the playouts. */
  points: number;
  strikes: number;
}

/** Small seeded generator so playouts are repeatable. */
function rng(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

/**
 * One possible world from the viewer's seat: their own hand and the deck are re-dealt from
 * the cards they can't see, keeping everything their clues (and the clues' meanings) tell them.
 */
export function sampleWorld(state: GameState, viewer: number, rand: () => number): GameState {
  const g = structuredClone(state);
  const mine = g.hands[viewer]!;
  const pool: Card[] = [...mine, ...g.drawPile].map((o) => ({ ...state.cards[o]! }));
  const notes = analyzeGame(state, viewer);
  // Most constrained cards first, so a consistent deal is easy to find.
  const allowed = new Map(
    mine.map((o) => [o, cardCandidates(state, o, viewer, notes, [viewer]).map((c) => `${c.id.suit}${c.id.rank}`)]),
  );
  // A card I'm due to blind-play for a bridge is the card the bridge needs (or, if it may be a
  // bluff, some playable card): that's what the convention tells me.
  if (viewer === state.currentPlayer) {
    const duty = bridgeDuty(state, notes);
    if (duty && mine.includes(duty.cardOrder)) {
      const ok = pool.filter((c) =>
        (c.suit === duty.needed.suit && c.rank === duty.needed.rank) ||
        ((duty.maybeBluff || duty.trashBluff) && isPlayable(state, c)));
      if (ok.length > 0) allowed.set(duty.cardOrder, ok.map((c) => `${c.suit}${c.rank}`));
    }
  }
  const order = [...mine].sort((a, b) => allowed.get(a)!.length - allowed.get(b)!.length);
  for (let attempt = 0; attempt < 20; attempt++) {
    const left = [...pool];
    const deal = new Map<number, Card>();
    let ok = true;
    for (const o of order) {
      const fits = left.filter((c) => allowed.get(o)!.includes(`${c.suit}${c.rank}`));
      if (fits.length === 0) {
        ok = false;
        break;
      }
      const pick = fits[Math.floor(rand() * fits.length)]!;
      left.splice(left.indexOf(pick), 1);
      deal.set(o, pick);
    }
    if (!ok) continue;
    for (let i = left.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [left[i], left[j]] = [left[j]!, left[i]!];
    }
    for (const [o, c] of deal) g.cards[o] = { ...g.cards[o]!, suit: c.suit, rank: c.rank };
    g.drawPile.forEach((o, i) => (g.cards[o] = { ...g.cards[o]!, suit: left[i]!.suit, rank: left[i]!.rank }));
    return g;
  }
  return g; // no consistent deal found: fall back to the real cards
}

/** Value of where a playout ended up, relative to where it started. */
function valueOf(start: GameState, end: GameState): { value: number; points: number; strikes: number } {
  const points = score(end) - score(start);
  const strikes = end.strikes - start.strikes;
  const lost = maxAchievableScore(start) - maxAchievableScore(end);
  const value =
    10 * points - 12 * strikes - 10 * lost + 1 * (end.clueTokens - start.clueTokens) - (end.status === 'strikeout' ? 200 : 0);
  return { value, points, strikes };
}

/**
 * Plays each candidate forward `depth` turns in `samples` sampled worlds (the same worlds for
 * every candidate, so the comparison is fair) and returns them best first.
 */
export function playOut(
  state: GameState,
  candidates: ScoredMove[],
  opts: { samples?: number; depth?: number; seed?: number } = {},
): PlayedOut[] {
  const samples = opts.samples ?? 6;
  const depth = opts.depth ?? 2 * state.config.numPlayers;
  const rand = rng(opts.seed ?? 12345);
  const worlds = Array.from({ length: samples }, () => sampleWorld(state, state.currentPlayer, rand));
  return candidates
    .map((m) => {
      let value = 0, points = 0, strikes = 0;
      for (const w of worlds) {
        let g = applyAction(w, m.action);
        for (let k = 0; k < depth && g.status === 'ongoing'; k++) g = applyAction(g, recommend(g)[0]!.action);
        const v = valueOf(w, g);
        value += v.value;
        points += v.points;
        strikes += v.strikes;
      }
      return { action: m.action, value: value / samples, points: points / samples, strikes: strikes / samples };
    })
    .sort((a, b) => b.value - a.value);
}

/**
 * Does playing it out agree with the rules? The best played-out move must be one of the
 * answers, and beat every non-answer among the top candidates.
 */
export function confirmByPlayout(
  state: GameState,
  ranking: ScoredMove[],
  answers: Action[],
  opts: { candidates?: number; samples?: number; depth?: number; seed?: number; tolerance?: number } = {},
): { ok: boolean; text: string; results: PlayedOut[] } {
  const keys = new Set(answers.map(actionKey));
  const top = ranking.filter((m) => m.score > 0).slice(0, opts.candidates ?? 4);
  for (const a of answers) if (!top.some((m) => actionKey(m.action) === actionKey(a))) {
    const m = ranking.find((x) => actionKey(x.action) === actionKey(a));
    if (m) top.push(m);
  }
  const results = playOut(state, top, opts);
  const bestWrong = results.find((r) => !keys.has(actionKey(r.action)));
  // Playouts are noisy, so the rules stand unless playing it out clearly prefers another move.
  const bestAnswer = results.find((r) => keys.has(actionKey(r.action)))!;
  const ok = !bestWrong || bestAnswer.value >= bestWrong.value - (opts.tolerance ?? 3);
  const turns = opts.depth ?? 2 * state.config.numPlayers;
  // Points alone undersell a save: it scores later. Say so instead of printing a smaller number.
  const text = !bestWrong
    ? 'Played out: no other move comes close.'
    : bestAnswer.points >= bestWrong.points
      ? `Played out over the next ${turns} turns: the answer averages ${bestAnswer.points.toFixed(1)} points, the best other move ${bestWrong.points.toFixed(1)}.`
      : `Played out over the next ${turns} turns: the answer plays a little less in that time (${bestAnswer.points.toFixed(1)} points against ${bestWrong.points.toFixed(1)}), but keeps last copies and clues that pay off later.`;
  return { ok, text, results };
}

/**
 * A stronger bot move: the rules' pick, unless the top few moves are close and playing them
 * out from this player's seat clearly prefers another one. Used by the Play-mode bots.
 */
export function chooseMove(
  state: GameState,
  opts: { candidates?: number; samples?: number; depth?: number; margin?: number } = {},
): ScoredMove {
  const ranking = recommend(state);
  const pick = ranking[0]!;
  const close = ranking.filter((m) => m.score > 0 && m.score >= pick.score - (opts.margin ?? 15)).slice(0, opts.candidates ?? 3);
  if (close.length <= 1) return pick;
  const results = playOut(state, close, { samples: opts.samples ?? 4, depth: opts.depth, seed: state.turn + 1 });
  const rulesPick = results.find((r) => actionKey(r.action) === actionKey(pick.action))!;
  const best = results[0]!;
  if (best.value <= rulesPick.value + 5) return pick;
  const chosen = close.find((m) => actionKey(m.action) === actionKey(best.action))!;
  return {
    ...chosen,
    reason: `${chosen.reason} Played out a couple of rounds, this does better than ${'the rules’ first choice'}.`,
  };
}
