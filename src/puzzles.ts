// Puzzle generator: plays convention games, keeps positions with one clearly
// best move, checks that move against how the game actually went, and saves
// everything the app needs to show and grade the position.

import { confirmByPlayout } from './rollout.ts';
import { isCritical } from './analysis.ts';
import {
  analyzeGame,
  actionKey,
  bridgeDuty,
  cardName,
  clueName,
  readClue,
  recommend,
  type CardId,
  type MoveKind,
  type ScoredMove,
} from './conventions.ts';
import { applyAction, createGame, replay } from './engine.ts';
/** Could this card still be played one day: is every lower card of its suit still around? */
function reachable(s: GameState, id: { suit: string; rank: number }): boolean {
  if (id.rank <= (s.stacks as Record<string, number>)[id.suit]!) return false;
  for (let k = (s.stacks as Record<string, number>)[id.suit]! + 1; k < id.rank; k++) {
    const copies = s.cards.filter((c) => c.suit === id.suit && c.rank === k).length;
    const gone = s.history.filter((x) => (x.type === 'discard' || (x.type === 'play' && !x.success)) && x.card.suit === id.suit && x.card.rank === k).length;
    if (gone >= copies) return false;
  }
  return true;
}
import type { Action, GameConfig, GameState, HistoryEntry } from './types.ts';
import { getPlayerView } from './view.ts';

export interface PuzzleSetup {
  numPlayers: number;
  config: GameConfig;
  deckOrder: CardId[];
  startingPlayer: number;
}

export interface Puzzle {
  id: string;
  setup: PuzzleSetup;
  /** Moves played before the puzzle position. Replay them to rebuild it. */
  actions: Action[];
  /** The player to move: the solver sees the game through their eyes. */
  viewer: number;
  category: MoveKind;
  /** 1 (easy) to 5 (hard). */
  difficulty: number;
  /** Every move that counts as correct (equivalent best moves). */
  answers: Action[];
  /** Every legal move, scored and explained, best first. */
  ranking: ScoredMove[];
  /** Readable history of the game so far. */
  log: string[];
  /** What the rest of the game confirmed about the answer. */
  verified: string;
  /** The answer and the moves that followed in the real game, up to where it paid off (at most 4 rounds). */
  future: Action[];
  source: { seed: number; turn: number };
  /** Short code for links and reports, from the position itself (see positionCode). */
  code?: string;
  /** No longer in the puzzle set: rebuilt from the archive and graded by today's rules. */
  retired?: boolean;
  /** Other moves (action keys) that played out as well as the answer: partial credit, counted as right. */
  alsoGood?: string[];
}

export interface GenerateOptions {
  count: number;
  /** Player counts to draw games from, used in rotation. Default [2, 3, 4]. */
  numPlayers?: number[];
  config?: Partial<GameConfig>;
  startSeed?: number;
  /** Stop after this many games even if `count` isn't reached. Default count * 20. */
  maxGames?: number;
  /** Most puzzles taken from one game. Default 2. */
  perGame?: number;
  /** Earliest turn, as rounds of play. Default 2 (mid-game, not the opening). */
  minRounds?: number;
  /** Highest share of the set any one category may take. Default 0.35. */
  maxShare?: number;
  /** Highest share for the easy categories (known plays, chop discards). Default 0.15. */
  easyShare?: number;
  /** Fewest points the best move must lead the first wrong move by. Default 10. */
  minGap?: number;
  /** Confirm each answer by playing the top moves out (default true). */
  playout?: boolean;
  /** Only keep these categories (e.g. ['bridge', 'save']). Category caps don't apply. */
  categories?: MoveKind[];
  onProgress?: (found: number, games: number) => void;
}

// ---------------------------------------------------------------- helpers

const DIFFICULTY_BASE: Partial<Record<MoveKind, number>> = {
  play: 1,
  'discard-chop': 1,
  'discard-trash': 2,
  'play-clue': 2,
  save: 2,
  bridge: 3,
  'bluff-clue': 3,
};

function clueFocus(state: GameState, a: Action): { focus: number | null; newly: number } | null {
  if (a.type !== 'clue') return null;
  const r = readClue(state, applyAction(state, a), a.target, a.clue, [state.currentPlayer]);
  return { focus: r.focus, newly: r.newlyTouched.length };
}

/** Two clues are the same move if they clue the same card for the same reason. */
function sameEffect(state: GameState, a: ScoredMove, b: ScoredMove): boolean {
  if (a.kind !== b.kind || a.action.type !== 'clue' || b.action.type !== 'clue') return false;
  if (a.action.target !== b.action.target) return false;
  const fa = clueFocus(state, a.action)!.focus;
  return fa !== null && fa === clueFocus(state, b.action)!.focus;
}

/** A one-line description of a move, from the mover's point of view. */
export function describeAction(state: GameState, a: Action): string {
  const p = state.currentPlayer;
  if (a.type === 'clue') return `Clue ${clueName(a.clue)} to P${a.target}`;
  const slot = state.hands[p]!.indexOf(a.cardOrder) + 1;
  return `${a.type === 'play' ? 'Play' : 'Discard'} slot ${slot}`;
}

function describeEntry(before: GameState, h: HistoryEntry, after: GameState): string {
  const who = `P${h.player}`;
  if (h.type === 'clue') {
    const slots = before.hands[h.target]!.map((o, i) => (h.touched.includes(o) ? i + 1 : 0)).filter(Boolean);
    return `${who} clues ${clueName(h.clue)} to P${h.target} (slot${slots.length > 1 ? 's' : ''} ${slots.join(', ')})`;
  }
  const what = `${cardName(h.card)} from slot ${h.slot + 1}`;
  if (h.type === 'discard') return `${who} discards ${what}`;
  // A play from a card with no clue on it is a blind play (a bridge or a bluff).
  if (!before.knowledge[h.card.order]?.clued) {
    return h.success ? `${who} blind-plays ${what}` : `${who} blind-plays ${what} and misses (strike ${after.strikes})`;
  }
  return h.success ? `${who} plays ${what}` : `${who} misplays ${what} (strike ${after.strikes})`;
}

/** Readable log of a game, one line per move. */
export function describeHistory(setup: PuzzleSetup, actions: Action[]): string[] {
  let g = createGame({ ...setup, config: setup.config });
  return actions.map((a, i) => {
    const next = applyAction(g, a);
    const line = `${i + 1}. ${describeEntry(g, next.history.at(-1)!, next)}`;
    g = next;
    return line;
  });
}

export function loadPuzzle(p: Puzzle): GameState {
  return replay({ ...p.setup, config: p.setup.config }, p.actions);
}

export type PuzzleVerdict = 'correct' | 'good' | 'weak' | 'mistake';

/** Grades a move using the stored ranking, so the app never needs to recompute it. */
export function checkAnswer(p: Puzzle, action: Action): { verdict: PuzzleVerdict; chosen: ScoredMove; best: ScoredMove } {
  const key = actionKey(action);
  const chosen = p.ranking.find((m) => actionKey(m.action) === key);
  if (!chosen) throw new Error(`illegal move for this puzzle: ${key}`);
  const best = p.ranking[0]!;
  if (p.answers.some((a) => actionKey(a) === key)) return { verdict: 'correct', chosen, best };
  const gap = best.score - chosen.score;
  const verdict: PuzzleVerdict = chosen.score > 0 && gap <= 20 ? 'good' : chosen.score >= 0 ? 'weak' : 'mistake';
  return { verdict, chosen, best };
}

// ---------------------------------------------------------------- verification

/** Checks the answer against what happened next in the same game (the bot played the answer). */
interface Verified {
  text: string;
  /** Index into the continuation of the move where the answer pays off. */
  at: number;
}

function verify(state: GameState, best: ScoredMove, future: HistoryEntry[]): Verified | null {
  const a = best.action;
  const fateAt = (order: number) => future.findIndex((h) => h.type !== 'clue' && h.card.order === order);
  const fate = (order: number) => future[fateAt(order)] as Exclude<HistoryEntry, { type: 'clue' }> | undefined;
  const nextBy = (player: number, after = 0) => {
    const i = future.findIndex((h, j) => j > after && h.player === player);
    return i < 0 ? Math.min(after + state.config.numPlayers, future.length - 1) : i;
  };

  switch (best.kind) {
    case 'play': {
      const h = future[0];
      return h?.type === 'play' && h.success ? { text: `the card was the ${cardName(h.card)} and played`, at: 0 } : null;
    }
    case 'bridge': {
      const h = future[0];
      if (!(h?.type === 'play' && h.success)) return null;
      const duty = bridgeDuty(state, analyzeGame(state));
      if (!duty) return null;
      const waitingCard = state.cards[duty.waitingCard]!;
      const waiting = fate(duty.waitingCard);
      if (h.card.suit !== waitingCard.suit) {
        // A bluff: the blind card played but doesn't connect. The clued card must survive.
        if (waiting && !(waiting.type === 'play' && waiting.success)) return null;
        return {
          text: `bluffed: the ${cardName(h.card)} played, and the ${cardName(waitingCard)} was kept as one away`,
          at: nextBy(duty.waitingHolder),
        };
      }
      if (!waiting || waiting.type !== 'play' || !waiting.success) return null;
      return { text: `bridged with the ${cardName(h.card)}, then the ${cardName(waiting.card)} played`, at: fateAt(duty.waitingCard) };
    }
    case 'bluff-clue': {
      const f = clueFocus(state, a)!.focus;
      if (f === null || a.type !== 'clue') return null;
      const seat = (state.currentPlayer + 1) % state.config.numPlayers;
      const ri = future.findIndex((h, j) => j > 0 && h.player === seat);
      const response = future[ri];
      if (!(response?.type === 'play' && response.success)) return null;
      const h = fate(f);
      if (h && !(h.type === 'play' && h.success)) return null;
      return {
        text: `P${seat} blind-played the ${cardName(response.card)}, and the ${cardName(state.cards[f]!)} was kept`,
        at: nextBy(a.target, ri),
      };
    }
    case 'play-clue': {
      const f = clueFocus(state, a)!.focus;
      const h = f === null ? undefined : fate(f);
      return h?.type === 'play' && h.success ? { text: `the ${cardName(h.card)} was played afterwards`, at: fateAt(f!) } : null;
    }
    case 'save': {
      const f = clueFocus(state, a)!.focus;
      if (f === null || a.type !== 'clue') return null;
      const h = fate(f);
      if (h && !(h.type === 'play' && h.success)) return null;
      return {
        text: `the ${cardName(state.cards[f]!)} was ${h ? 'saved and later played' : 'kept to the end'}`,
        at: h ? fateAt(f) : nextBy(a.target),
      };
    }
    case 'discard-chop':
    case 'discard-trash': {
      if (a.type !== 'discard') return null;
      const card = state.cards[a.cardOrder]!;
      return isCritical(state, card) ? null : { text: `the discarded ${cardName(card)} was safe to lose`, at: 0 };
    }
    default:
      return null; // fill-in clues and negative moves don't make good puzzles
  }
}

// ---------------------------------------------------------------- candidates

function buildCandidate(
  state: GameState,
  ranking: ScoredMove[],
  future: HistoryEntry[],
  minGap: number,
): (Omit<Puzzle, 'id' | 'setup' | 'actions' | 'log' | 'source' | 'future'> & { payoffAt: number }) | null {
  const best = ranking[0]!;
  if (best.score <= 0) return null;

  const answers = ranking.filter(
    (m) => m.score >= best.score - 3 || (m.score >= best.score - 8 && sameEffect(state, m, best)),
  );
  const firstWrong = ranking.find((m) => !answers.includes(m));
  if (firstWrong && firstWrong.score > best.score - minGap) return null;
  if (answers.some((m) => m.kind !== best.kind)) return null; // keep the lesson unambiguous
  if (answers.length > 4) return null; // "any clue works" teaches nothing
  // An answer whose own reason admits it breaks good touch isn't a model move.
  if (/misread later|extra one will sit in hand/.test(best.reason)) return null;
  // Too easy to teach anything: a known play or known trash with no real rival.
  if ((best.kind === 'play' || best.kind === 'discard-trash') && (!firstWrong || firstWrong.score < best.score - 25)) return null;

  // Nor a forced discard: with no clues left, everything else throws away or gambles on a card.
  if (best.kind === 'discard-chop' && state.clueTokens === 0 && (!firstWrong || firstWrong.score <= 12)) return null;

  const verified = verify(state, best, future);
  if (!verified) return null;

  let difficulty = DIFFICULTY_BASE[best.kind] ?? 2;
  const plausible = ranking.filter((m) => m.score > 0 && !answers.includes(m)).length;
  if (plausible >= 3) difficulty += 1;
  const cf = clueFocus(state, best.action);
  if (cf && cf.newly > 1) difficulty += 1; // the solver must work out the focus
  if (/bridge/.test(best.reason) && best.kind === 'play-clue') difficulty += 1;
  difficulty = Math.max(1, Math.min(5, difficulty));

  return {
    viewer: state.currentPlayer,
    category: best.kind,
    difficulty,
    answers: answers.map((m) => m.action),
    ranking,
    verified: verified.text,
    payoffAt: verified.at,
  };
}

// ---------------------------------------------------------------- generator

export function generatePuzzles(opts: GenerateOptions): Puzzle[] {
  const playerCounts = opts.numPlayers ?? [2, 3, 4];
  const startSeed = opts.startSeed ?? 1;
  const maxGames = opts.maxGames ?? opts.count * 20;
  const perGame = opts.perGame ?? 2;
  const minRounds = opts.minRounds ?? 2;
  const maxShare = opts.maxShare ?? 0.35;
  const minGap = opts.minGap ?? 10;
  const easy = new Set<MoveKind>(['play', 'discard-chop']);
  const capFor = (k: MoveKind) =>
    Math.max(1, Math.ceil(opts.count * (easy.has(k) ? (opts.easyShare ?? 0.15) : maxShare)));
  const tag = opts.config?.suits?.includes('rainbow') ? 'rainbow' : 'std';

  const puzzles: Puzzle[] = [];
  const perCategory = new Map<MoveKind, number>();

  for (let i = 0; i < maxGames && puzzles.length < opts.count; i++) {
    const seed = startSeed + i;
    const numPlayers = playerCounts[i % playerCounts.length]!;
    const first = createGame({ numPlayers, seed, config: opts.config });
    const setup: PuzzleSetup = {
      numPlayers,
      config: first.config,
      deckOrder: first.cards.map((c) => ({ suit: c.suit, rank: c.rank })),
      startingPlayer: first.currentPlayer,
    };

    // Play the game out with the convention bot, keeping every position.
    const states: GameState[] = [];
    const rankings: ScoredMove[][] = [];
    let g = first;
    while (g.status === 'ongoing') {
      const ranking = recommend(g);
      states.push(g);
      rankings.push(ranking);
      g = applyAction(g, ranking[0]!.action);
    }
    const history = g.history;
    const actions = history.map((h): Action =>
      h.type === 'clue' ? { type: 'clue', target: h.target, clue: h.clue } : { type: h.type, cardOrder: h.card.order },
    );

    // Only positions before anyone's first misplay: after a strike the history (and the
    // teammates' reads shown in it) would teach a mistake.
    // Nor after a last copy someone could still have played was thrown away: that's a mistake too.
    const firstMiss = history.findIndex((h, i) => (h.type === 'play' && !h.success) ||
      (h.type === 'discard' && isCritical(states[i]!, h.card) && reachable(states[i]!, h.card)));
    const cutoff = firstMiss < 0 ? Infinity : firstMiss;
    const candidates = states
      .map((s, t) => ({ t, c: t >= minRounds * numPlayers && t < cutoff ? buildCandidate(s, rankings[t]!, history.slice(t), minGap) : null }))
      .filter((x): x is { t: number; c: NonNullable<typeof x.c> } => x.c !== null)
      // Prefer rare categories, then harder positions.
      .sort(
        (a, b) =>
          (perCategory.get(a.c.category) ?? 0) - (perCategory.get(b.c.category) ?? 0) ||
          b.c.difficulty - a.c.difficulty,
      );

    const takenTurns: number[] = [];
    for (const { t, c } of candidates) {
      if (puzzles.length >= opts.count || takenTurns.length >= perGame) break;
      if (opts.categories) {
        if (!opts.categories.includes(c.category)) continue;
      } else if ((perCategory.get(c.category) ?? 0) >= capFor(c.category)) continue;
      if (takenTurns.some((u) => Math.abs(u - t) < numPlayers)) continue; // spread them out
      // Rule 6, checked by playing it out: keep the puzzle only if simulating the top moves
      // from the solver's seat agrees with the rules' answer.
      const played = opts.playout === false ? null : confirmByPlayout(states[t]!, c.ranking, c.answers);
      if (played && !played.ok) continue;
      if (played) c.verified = `${c.verified.replace(/\.?$/, '.')} ${played.text}`;
      takenTurns.push(t);
      perCategory.set(c.category, (perCategory.get(c.category) ?? 0) + 1);
      const before = actions.slice(0, t);
      const { payoffAt, ...rest } = c;
      const span = Math.min(Math.max(payoffAt, 0) + 1, numPlayers * 4);
      puzzles.push({
        id: `${numPlayers}p-${tag}-s${seed}-t${t + 1}`,
        code: positionCode(`${numPlayers}p-${tag}-s${seed}-t${t + 1}`, before),
        setup,
        actions: before,
        future: actions.slice(t, t + span),
        log: describeHistory(setup, before),
        source: { seed, turn: t + 1 },
        ...rest,
      });
    }
    opts.onProgress?.(puzzles.length, i + 1);
  }
  return puzzles;
}

// ---------------------------------------------------------------- text preview

const suitLetter = (suit: string) => (suit === 'rainbow' ? 'M' : suit[0]!.toUpperCase());

function cardLabel(state: GameState, order: number, hidden: boolean): string {
  const k = state.knowledge[order]!;
  const mark = k.clued ? '*' : '';
  if (!hidden) {
    const c = state.cards[order]!;
    return `${suitLetter(c.suit)}${c.rank}${mark}`;
  }
  const s = k.possibleSuits.length === 1 ? suitLetter(k.possibleSuits[0]!) : '?';
  const r = k.possibleRanks.length === 1 ? String(k.possibleRanks[0]) : '?';
  return `${s}${r}${mark}`;
}

/** Plain-text view of a puzzle from the solver's seat; pass showAnswer to include the solution. */
export function renderPuzzle(p: Puzzle, opts: { showAnswer?: boolean; logLines?: number } = {}): string {
  const s = loadPuzzle(p);
  const v = getPlayerView(s, p.viewer);
  const out: string[] = [];
  out.push(`Puzzle ${p.id} · difficulty ${p.difficulty}/5 · you are P${p.viewer}`);
  out.push(`Clues ${v.clueTokens}/${v.maxClueTokens} · strikes ${v.strikes}/${v.maxStrikes} · deck ${v.drawPileSize}`);
  out.push(`Stacks: ${v.suits.map((x) => `${x} ${v.stacks[x]}`).join(', ')}`);
  out.push(`Discards: ${v.discardPile.map((c) => cardName(c)).join(', ') || 'none'}`);
  out.push('Hands (slot 1 = newest, * = clued):');
  for (let q = 0; q < v.numPlayers; q++) {
    const hand = s.hands[q]!.map((o) => cardLabel(s, o, q === p.viewer)).join(' ');
    out.push(`  P${q}${q === p.viewer ? ' (you)' : ''}: ${hand}`);
  }
  const n = opts.logLines ?? 8;
  out.push(`Last moves:`);
  for (const line of p.log.slice(-n)) out.push(`  ${line}`);
  if (opts.showAnswer) {
    out.push('Answer:');
    for (const a of p.answers) {
      const m = p.ranking.find((x) => actionKey(x.action) === actionKey(a))!;
      out.push(`  ✓ ${describeAction(s, a)}: ${m.reason}`);
    }
    out.push(`  Checked: ${p.verified}`);
    // The most tempting wrong moves: real alternatives first, filler clues last.
    const wrong = p.ranking
      .filter((m) => !p.answers.some((a) => actionKey(a) === actionKey(m.action)))
      .sort((x, y) => Number(x.kind === 'fill-in-clue') - Number(y.kind === 'fill-in-clue') || y.score - x.score)
      .slice(0, 3);
    for (const m of wrong) out.push(`  ✗ ${describeAction(s, m.action)}: ${m.reason}`);
  }
  return out.join('\n');
}


// ---------------------------------------------------------------- codes and archive
// A puzzle's code comes from the position: the deal and every move so far. The same
// position always gets the same code, even after the puzzles are regenerated, and the
// archive keeps every position ever published so old codes keep working.

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** FNV-1a hash of a string, as a WR-XXXXX code (older codes: 5 characters; position codes: 6). */
export function codeOf(text: string, length = 5): string {
  let h = 2166136261;
  for (const ch of text) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  let out = '';
  // Past 5 characters the 32-bit hash runs out, so mix in a second pass for the rest.
  let h2 = h ^ 0x9e3779b9;
  for (const ch of text) { h2 = Math.imul(h2 ^ ch.charCodeAt(0), 0x85ebca6b) >>> 0; }
  for (let i = 0; i < length; i++) {
    const src = i < 5 ? h : h2;
    out += CODE_CHARS[src % CODE_CHARS.length];
    if (i < 5) h = Math.floor(h / CODE_CHARS.length); else h2 = Math.floor(h2 / CODE_CHARS.length);
  }
  return 'WR-' + out;
}

const SUIT_CH: Record<string, string> = { red: 'r', yellow: 'y', green: 'g', blue: 'b', purple: 'p', rainbow: 'm' };
const CH_SUIT: Record<string, string> = Object.fromEntries(Object.entries(SUIT_CH).map(([k, v]) => [v, k]));

/** Compact text for a list of moves: p12 (play card 12), d7 (discard), c1r3 / c2sg (clue). */
export function encodeActions(actions: Action[]): string {
  return actions.map((a) =>
    a.type === 'clue'
      ? `c${a.target}${a.clue.kind === 'rank' ? 'r' + a.clue.rank : 's' + SUIT_CH[a.clue.suit]}`
      : `${a.type === 'play' ? 'p' : 'd'}${a.cardOrder}`,
  ).join(' ');
}

export function decodeActions(text: string): Action[] {
  if (!text) return [];
  return text.split(' ').map((t): Action => {
    if (t[0] === 'p') return { type: 'play', cardOrder: +t.slice(1) };
    if (t[0] === 'd') return { type: 'discard', cardOrder: +t.slice(1) };
    const target = +t[1]!;
    return t[2] === 'r'
      ? { type: 'clue', target, clue: { kind: 'rank', rank: +t.slice(3) as never } }
      : { type: 'clue', target, clue: { kind: 'suit', suit: CH_SUIT[t.slice(3)] as never } };
  });
}

/** The code for a position: which deal (from the puzzle id) plus the moves so far. */
export function positionCode(id: string, actions: Action[]): string {
  const deal = id.replace(/-t\d+$/, '');
  return codeOf(`${deal}|${encodeActions(actions)}`, 6);
}

/** One archived position: enough to rebuild it exactly. */
export interface ArchivedPosition {
  /** Puzzle id (players, variant, seed, turn): the deal comes from the seed. */
  i: string;
  /** The moves before the position, as encodeActions text. */
  a: string;
  /** The solver's seat. */
  v: number;
}

/** Rebuilds an archived position as a puzzle, graded by today's rules. */
export function puzzleFromArchive(code: string, e: ArchivedPosition, variants: { rainbow: GameConfig }): Puzzle {
  const m = e.i.match(/^(\d)p-(std|rainbow)-s(\d+)-t(\d+)$/);
  if (!m) throw new Error(`bad archived id ${e.i}`);
  const g0 = createGame({ numPlayers: +m[1]!, seed: +m[3]!, config: m[2] === 'rainbow' ? variants.rainbow : undefined });
  const setup: PuzzleSetup = {
    numPlayers: g0.config.numPlayers,
    config: g0.config,
    deckOrder: [...g0.hands.flat(), ...g0.drawPile].sort((x, y) => x - y).map((o) => ({ suit: g0.cards[o]!.suit, rank: g0.cards[o]!.rank })),
    startingPlayer: g0.currentPlayer,
  };
  const actions = decodeActions(e.a);
  const state = replay({ ...setup }, actions);
  const ranking = recommend(state);
  const best = ranking[0]!;
  const answers = ranking.filter((x) => x.kind === best.kind && x.score >= best.score - 3).map((x) => x.action);
  return {
    id: e.i, code, retired: true, setup, actions, viewer: e.v, category: best.kind, difficulty: 3,
    answers, ranking, log: describeHistory(setup, actions),
    verified: 'This position is no longer in the puzzle set, so it’s graded by today’s rules and isn’t rated.',
    future: [], source: { seed: +m[3]!, turn: +m[4]! },
  };
}
