// What one player is allowed to see. Use this for any UI or puzzle so the
// player's own cards are never leaked.

import type { Card, CardKnowledge, GameState, HistoryEntry, SuitId } from './types.ts';

export interface VisibleCard {
  order: number;
  /** null for the viewer's own cards. */
  card: Card | null;
  knowledge: CardKnowledge;
}

export interface PlayerView {
  viewer: number;
  numPlayers: number;
  suits: SuitId[];
  hands: VisibleCard[][];
  stacks: Record<SuitId, number>;
  discardPile: Card[];
  drawPileSize: number;
  clueTokens: number;
  maxClueTokens: number;
  strikes: number;
  maxStrikes: number;
  currentPlayer: number;
  turn: number;
  turnsLeft: number | null;
  status: GameState['status'];
  /** Played and discarded cards are public, so the full history is visible. */
  history: HistoryEntry[];
}

export function getPlayerView(state: GameState, viewer: number): PlayerView {
  const hands = state.hands.map((hand, p) =>
    hand.map((order) => ({
      order,
      card: p === viewer ? null : { ...state.cards[order]! },
      knowledge: structuredClone(state.knowledge[order]!),
    })),
  );
  return {
    viewer,
    numPlayers: state.config.numPlayers,
    suits: [...state.config.suits],
    hands,
    stacks: { ...state.stacks },
    discardPile: state.discardPile.map((o) => ({ ...state.cards[o]! })),
    drawPileSize: state.drawPile.length,
    clueTokens: state.clueTokens,
    maxClueTokens: state.config.maxClueTokens,
    strikes: state.strikes,
    maxStrikes: state.config.maxStrikes,
    currentPlayer: state.currentPlayer,
    turn: state.turn,
    turnsLeft: state.turnsLeft,
    status: state.status,
    history: structuredClone(state.history),
  };
}
