// Elo-style ratings for solvers and puzzles, the way chess puzzle sites do it.
// A solve is a "game" between the solver and the puzzle: solving a puzzle rated
// above you gains a lot, missing one rated below you costs a lot, and the
// puzzle's own rating moves the opposite way.
export const START_RATING = 1200;
export const FLOOR = 100;
export const CEILING = 3500;
/** Score for one attempt: a best move wins, a playable move draws, anything else loses. */
export function scoreOf(outcome) {
    return outcome === 'correct' ? 1 : outcome === 'good' ? 0.5 : 0;
}
/** A puzzle's starting rating, from its 1-5 difficulty: 900, 1100, 1300, 1500, 1700. */
export function baseRating(difficulty) {
    return 700 + 200 * Math.min(5, Math.max(1, difficulty));
}
/** Chance the solver gets it right, by the usual Elo curve. */
export function expected(solver, puzzle) {
    return 1 / (1 + 10 ** ((puzzle - solver) / 400));
}
/** New solvers move fast, settled ones slowly. */
export function solverK(n) {
    return n < 20 ? 40 : n < 60 ? 28 : 20;
}
/** Puzzles settle as more people try them. */
export function puzzleK(n) {
    return Math.max(8, 32 / Math.sqrt(n + 1));
}
const clamp = (r) => Math.min(CEILING, Math.max(FLOOR, r));
/** Rates one first attempt at a puzzle and returns both new ratings. */
export function rateAttempt(solver, puzzle, outcome) {
    const e = expected(solver.r, puzzle.r);
    const s = scoreOf(outcome);
    const solverDelta = Math.round(solverK(solver.n) * (s - e));
    const puzzleDelta = Math.round(puzzleK(puzzle.n) * (e - s));
    return {
        solver: { r: clamp(solver.r + solverDelta), n: solver.n + 1 },
        puzzle: { r: clamp(puzzle.r + puzzleDelta), n: puzzle.n + 1 },
        solverDelta,
        puzzleDelta,
        expected: e,
    };
}
