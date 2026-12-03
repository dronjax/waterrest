// Core types for the Hanabi rules engine.
// The engine is pure: every function takes a state and returns a new one.

export type SuitId = string;
export type Rank = 1 | 2 | 3 | 4 | 5;
export const RANKS: readonly Rank[] = [1, 2, 3, 4, 5];

/** How many copies of each rank exist per suit (standard deck). */
export const RANK_COPIES: Readonly<Record<Rank, number>> = { 1: 3, 2: 2, 3: 2, 4: 2, 5: 1 };

export interface GameConfig {
  numPlayers: number; // 2-5
  suits: SuitId[];
  /** Suits touched by every color clue. They cannot be named in a clue. */
  rainbowSuits: SuitId[];
  /** Suits with a single copy of each rank (every card is unique). */
  uniqueSuits: SuitId[];
  handSize: number; // 5 for 2-3 players, 4 for 4-5
  maxClueTokens: number; // 8
  maxStrikes: number; // 3 — the game ends on this strike
  /** Official rule: a strikeout scores 0. Set false to keep the stacks' total. */
  strikeoutScoresZero: boolean;
}

/** A physical card. `order` is its unique id: its position in the shuffled deck. */
export interface Card {
  order: number;
  suit: SuitId;
  rank: Rank;
}

/** What the holder of a card can deduce about it from clues alone. */
export interface CardKnowledge {
  order: number;
  possibleSuits: SuitId[];
  possibleRanks: Rank[];
  /** True once any clue has touched this card. */
  clued: boolean;
  /** Indices into `state.history` of the clues that touched this card. */
  touchedBy: number[];
}

export type Clue = { kind: 'suit'; suit: SuitId } | { kind: 'rank'; rank: Rank };

export type Action =
  | { type: 'play'; cardOrder: number }
  | { type: 'discard'; cardOrder: number }
  | { type: 'clue'; target: number; clue: Clue };

export type HistoryEntry =
  | {
      type: 'play';
      turn: number;
      player: number;
      card: Card;
      slot: number; // 0 = newest (leftmost)
      success: boolean;
      drew: number | null; // order of the card drawn, if any
    }
  | {
      type: 'discard';
      turn: number;
      player: number;
      card: Card;
      slot: number;
      drew: number | null;
    }
  | {
      type: 'clue';
      turn: number;
      player: number;
      target: number;
      clue: Clue;
      touched: number[]; // card orders touched
    };

export type GameStatus =
  | 'ongoing'
  | 'perfect' // every stack completed
  | 'strikeout' // too many misplays
  | 'deck-out'; // final round finished

export interface GameState {
  config: GameConfig;
  /** Every card in the game, indexed by `order`. */
  cards: Card[];
  /** Orders of the undrawn cards; index 0 is the top of the deck. */
  drawPile: number[];
  /** hands[p] lists card orders; index 0 is the newest card (slot 1, leftmost). */
  hands: number[][];
  /** Knowledge per card order, for every card that has been in a hand. */
  knowledge: Record<number, CardKnowledge>;
  /** Highest rank played on each suit's stack (0 = empty). */
  stacks: Record<SuitId, number>;
  /** Orders of discarded and misplayed cards, oldest first. */
  discardPile: number[];
  clueTokens: number;
  strikes: number;
  currentPlayer: number;
  /** Number of actions taken so far. */
  turn: number;
  /** null until the deck runs out; then the number of turns left in the final round. */
  turnsLeft: number | null;
  status: GameStatus;
  history: HistoryEntry[];
}

export class IllegalActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IllegalActionError';
  }
}
