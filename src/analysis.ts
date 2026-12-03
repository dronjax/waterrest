// Derived facts about a position. These are rule-level truths (not
// conventions), useful to a convention or puzzle layer built on top.

import { RANKS, type GameState, type Rank, type SuitId } from './types.ts';
import { copiesOf, score } from './engine.ts';

type CardId = { suit: SuitId; rank: Rank };

function discardedCount(state: GameState, c: CardId): number {
  return state.discardPile.filter((o) => {
    const d = state.cards[o]!;
    return d.suit === c.suit && d.rank === c.rank;
  }).length;
}

/** Every copy of this card is in the discard pile. */
export function isDead(state: GameState, c: CardId): boolean {
  return discardedCount(state, c) >= copiesOf(state.config, c.suit, c.rank);
}

/** Highest rank this suit can still reach. */
export function maxReachableRank(state: GameState, suit: SuitId): number {
  for (const rank of RANKS) {
    if (rank > (state.stacks[suit] ?? 0) && isDead(state, { suit, rank })) return rank - 1;
  }
  return 5;
}

/** Highest score still achievable given what has been discarded. */
export function maxAchievableScore(state: GameState): number {
  return state.config.suits.reduce((n, s) => n + maxReachableRank(state, s), 0);
}

/** Already played, or can never be played because a lower card is gone. */
export function isTrash(state: GameState, c: CardId): boolean {
  const top = state.stacks[c.suit] ?? 0;
  return c.rank <= top || c.rank > maxReachableRank(state, c.suit);
}

/** Not trash, and this is the last copy left in the game. */
export function isCritical(state: GameState, c: CardId): boolean {
  return !isTrash(state, c) && discardedCount(state, c) === copiesOf(state.config, c.suit, c.rank) - 1;
}

/**
 * Pace: how many more discards the team can afford before the maximum score
 * becomes impossible. Negative pace means the max score is already out of reach.
 */
export function pace(state: GameState): number {
  return score(state) + state.drawPile.length + state.config.numPlayers - maxAchievableScore(state);
}
