// Core types for the Hanabi rules engine.
// The engine is pure: every function takes a state and returns a new one.
export const RANKS = [1, 2, 3, 4, 5];
/** How many copies of each rank exist per suit (standard deck). */
export const RANK_COPIES = { 1: 3, 2: 2, 3: 2, 4: 2, 5: 1 };
export class IllegalActionError extends Error {
    constructor(message) {
        super(message);
        this.name = 'IllegalActionError';
    }
}
