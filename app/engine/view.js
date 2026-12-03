// What one player is allowed to see. Use this for any UI or puzzle so the
// player's own cards are never leaked.
export function getPlayerView(state, viewer) {
    const hands = state.hands.map((hand, p) => hand.map((order) => ({
        order,
        card: p === viewer ? null : { ...state.cards[order] },
        knowledge: structuredClone(state.knowledge[order]),
    })));
    return {
        viewer,
        numPlayers: state.config.numPlayers,
        suits: [...state.config.suits],
        hands,
        stacks: { ...state.stacks },
        discardPile: state.discardPile.map((o) => ({ ...state.cards[o] })),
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
