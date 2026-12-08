import {
  IllegalActionError,
  RANKS,
  RANK_COPIES,
  type Action,
  type Card,
  type CardKnowledge,
  type Clue,
  type GameConfig,
  type GameState,
  type Rank,
  type SuitId,
} from './types.ts';

export const DEFAULT_SUITS: SuitId[] = ['red', 'yellow', 'green', 'blue', 'purple'];

/**
 * The table's rainbow variant: rainbow is a sixth color with its own clue and
 * one copy of each rank, so every rainbow card is unique. Red doesn't touch it.
 */
export const RAINBOW_VARIANT: Partial<GameConfig> = {
  suits: [...DEFAULT_SUITS, 'rainbow'],
  rainbowSuits: [],
  uniqueSuits: ['rainbow'],
};

/** The multicolor variant some tables play: every color clue touches rainbow, and it can't be named. */
export const MULTICOLOR_VARIANT: Partial<GameConfig> = {
  suits: [...DEFAULT_SUITS, 'rainbow'],
  rainbowSuits: ['rainbow'],
  uniqueSuits: ['rainbow'],
};

export function defaultConfig(numPlayers: number, overrides: Partial<GameConfig> = {}): GameConfig {
  const config: GameConfig = {
    numPlayers,
    suits: [...DEFAULT_SUITS],
    rainbowSuits: [],
    uniqueSuits: [],
    handSize: numPlayers <= 3 ? 5 : 4,
    maxClueTokens: 8,
    maxStrikes: 3,
    strikeoutScoresZero: true,
    ...overrides,
  };
  validateConfig(config);
  return config;
}

function validateConfig(c: GameConfig): void {
  if (!Number.isInteger(c.numPlayers) || c.numPlayers < 2 || c.numPlayers > 5) {
    throw new Error(`numPlayers must be 2-5, got ${c.numPlayers}`);
  }
  if (c.suits.length < 1 || new Set(c.suits).size !== c.suits.length) {
    throw new Error('suits must be a non-empty list of unique ids');
  }
  for (const s of [...c.rainbowSuits, ...c.uniqueSuits]) {
    if (!c.suits.includes(s)) throw new Error(`special suit ${s} is not in suits`);
  }
  if (c.suits.every((s) => c.rainbowSuits.includes(s))) {
    throw new Error('at least one suit must be clueable by color');
  }
  if (!Number.isInteger(c.handSize) || c.handSize < 1) throw new Error('handSize must be >= 1');
  if (c.maxClueTokens < 1 || c.maxStrikes < 1) throw new Error('token limits must be >= 1');
  if (deckSize(c) < c.numPlayers * c.handSize) throw new Error('deck too small to deal');
}

/** How many copies of a card exist in the deck. */
export function copiesOf(config: GameConfig, suit: SuitId, rank: Rank): number {
  return config.uniqueSuits.includes(suit) ? 1 : RANK_COPIES[rank];
}

export function isRainbow(config: GameConfig, suit: SuitId): boolean {
  return config.rainbowSuits.includes(suit);
}

/** Suits that can be named in a color clue. */
export function clueableSuits(config: GameConfig): SuitId[] {
  return config.suits.filter((s) => !isRainbow(config, s));
}

export function deckSize(config: GameConfig): number {
  return buildDeck(config).length;
}

/** The full sorted deck for a config, before shuffling. */
export function buildDeck(config: GameConfig): Array<{ suit: SuitId; rank: Rank }> {
  const deck: Array<{ suit: SuitId; rank: Rank }> = [];
  for (const suit of config.suits) {
    for (const rank of RANKS) {
      for (let i = 0; i < copiesOf(config, suit, rank); i++) deck.push({ suit, rank });
    }
  }
  return deck;
}

/** Small deterministic PRNG (mulberry32) so a seed always yields the same deck. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffledDeck(config: GameConfig, seed: number) {
  const deck = buildDeck(config);
  const rand = seededRandom(seed);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck;
}

export interface GameSetup {
  numPlayers: number;
  /** Shuffle seed. Ignored when `deckOrder` is given. */
  seed?: number;
  /** Exact deck, top first. Must be a full, valid deck for the config. Useful for puzzles. */
  deckOrder?: Array<{ suit: SuitId; rank: Rank }>;
  startingPlayer?: number;
  config?: Partial<GameConfig>;
}

/**
 * Creates a new game. Cards are dealt one player at a time (player 0 gets the
 * first `handSize` cards). Each drawn card goes to slot 0, so the first card
 * dealt ends up rightmost (the oldest card).
 */
export function createGame(setup: GameSetup): GameState {
  const config = defaultConfig(setup.numPlayers, setup.config);
  const order = setup.deckOrder ?? shuffledDeck(config, setup.seed ?? Date.now());
  validateDeckOrder(config, order);

  const cards: Card[] = order.map((c, i) => ({ order: i, suit: c.suit, rank: c.rank }));
  const start = setup.startingPlayer ?? 0;
  if (!Number.isInteger(start) || start < 0 || start >= config.numPlayers) {
    throw new Error(`startingPlayer out of range: ${start}`);
  }

  const state: GameState = {
    config,
    cards,
    drawPile: cards.map((c) => c.order),
    hands: Array.from({ length: config.numPlayers }, () => []),
    knowledge: {},
    stacks: Object.fromEntries(config.suits.map((s) => [s, 0])),
    discardPile: [],
    clueTokens: config.maxClueTokens,
    strikes: 0,
    currentPlayer: start,
    turn: 0,
    turnsLeft: null,
    status: 'ongoing',
    history: [],
  };

  for (let p = 0; p < config.numPlayers; p++) {
    for (let i = 0; i < config.handSize; i++) drawCard(state, p);
  }
  // A deck exactly the size of the deal starts in the final round.
  if (state.drawPile.length === 0) state.turnsLeft = config.numPlayers;
  return state;
}

function validateDeckOrder(config: GameConfig, order: Array<{ suit: SuitId; rank: Rank }>): void {
  const key = (c: { suit: SuitId; rank: Rank }) => `${c.suit}:${c.rank}`;
  const expected = new Map<string, number>();
  for (const c of buildDeck(config)) expected.set(key(c), (expected.get(key(c)) ?? 0) + 1);
  if (order.length !== deckSize(config)) {
    throw new Error(`deckOrder has ${order.length} cards, expected ${deckSize(config)}`);
  }
  for (const c of order) {
    const k = key(c);
    const left = expected.get(k);
    if (!left) throw new Error(`deckOrder has an invalid or extra card: ${k}`);
    expected.set(k, left - 1);
  }
}

/** Draws the top card into a player's hand (mutates; internal use only). Returns the order drawn. */
function drawCard(state: GameState, player: number): number | null {
  const order = state.drawPile.shift();
  if (order === undefined) return null;
  state.hands[player]!.unshift(order);
  state.knowledge[order] = {
    order,
    possibleSuits: [...state.config.suits],
    possibleRanks: [...RANKS],
    clued: false,
    touchedBy: [],
  };
  return order;
}

// ---------------------------------------------------------------- queries

export function score(state: GameState): number {
  if (state.status === 'strikeout' && state.config.strikeoutScoresZero) return 0;
  return Object.values(state.stacks).reduce((a, b) => a + b, 0);
}

export function maxPossibleScore(config: GameConfig): number {
  return config.suits.length * 5;
}

export function isPlayable(state: GameState, card: { suit: SuitId; rank: Rank }): boolean {
  return state.stacks[card.suit] === card.rank - 1;
}

export function clueTouches(state: GameState, target: number, clue: Clue): number[] {
  return state.hands[target]!.filter((o) => cardMatchesClue(state.config, state.cards[o]!, clue));
}

export function cardMatchesClue(config: GameConfig, card: { suit: SuitId; rank: Rank }, clue: Clue): boolean {
  if (clue.kind === 'rank') return card.rank === clue.rank;
  return card.suit === clue.suit || isRainbow(config, card.suit);
}

/** Returns null if the action is legal for the current player, otherwise the reason it is not. */
export function validateAction(state: GameState, action: Action): string | null {
  if (state.status !== 'ongoing') return `game is over (${state.status})`;
  const me = state.currentPlayer;
  const hand = state.hands[me]!;

  switch (action.type) {
    case 'play':
      if (!hand.includes(action.cardOrder)) return `card ${action.cardOrder} is not in player ${me}'s hand`;
      return null;
    case 'discard':
      if (!hand.includes(action.cardOrder)) return `card ${action.cardOrder} is not in player ${me}'s hand`;
      if (state.clueTokens >= state.config.maxClueTokens) {
        return 'cannot discard while clue tokens are full';
      }
      return null;
    case 'clue': {
      const { target, clue } = action;
      if (state.clueTokens <= 0) return 'no clue tokens left';
      if (!Number.isInteger(target) || target < 0 || target >= state.config.numPlayers) {
        return `no player ${target}`;
      }
      if (target === me) return 'cannot clue yourself';
      if (clue.kind === 'suit' && !state.config.suits.includes(clue.suit)) {
        return `unknown suit: ${clue.suit}`;
      }
      if (clue.kind === 'suit' && isRainbow(state.config, clue.suit)) {
        return `${clue.suit} cannot be named in a clue`;
      }
      if (clue.kind === 'rank' && !RANKS.includes(clue.rank)) return `invalid rank: ${clue.rank}`;
      if (clueTouches(state, target, clue).length === 0) return 'clue must touch at least one card';
      return null;
    }
    default:
      return 'unknown action type';
  }
}

/** Every legal action for the current player. Clues that touch nothing are excluded. */
export function legalActions(state: GameState): Action[] {
  if (state.status !== 'ongoing') return [];
  const me = state.currentPlayer;
  const actions: Action[] = [];
  for (const cardOrder of state.hands[me]!) actions.push({ type: 'play', cardOrder });
  if (state.clueTokens < state.config.maxClueTokens) {
    for (const cardOrder of state.hands[me]!) actions.push({ type: 'discard', cardOrder });
  }
  if (state.clueTokens > 0) {
    for (let t = 0; t < state.config.numPlayers; t++) {
      if (t === me) continue;
      const clues: Clue[] = [
        ...clueableSuits(state.config).map((suit): Clue => ({ kind: 'suit', suit })),
        ...RANKS.map((rank): Clue => ({ kind: 'rank', rank })),
      ];
      for (const clue of clues) {
        if (clueTouches(state, t, clue).length > 0) actions.push({ type: 'clue', target: t, clue });
      }
    }
  }
  return actions;
}

// ---------------------------------------------------------------- transitions

/** Applies a legal action and returns the new state. Throws IllegalActionError otherwise. */
export function applyAction(prev: GameState, action: Action): GameState {
  const error = validateAction(prev, action);
  if (error) throw new IllegalActionError(error);

  // Copy-on-write: cards, knowledge entries and history entries are treated as immutable, so a
  // shallow copy of the containers is enough (structuredClone was most of the bot's time).
  const state: GameState = {
    ...prev,
    cards: prev.cards,
    drawPile: [...prev.drawPile],
    hands: prev.hands.map((h) => [...h]),
    knowledge: { ...prev.knowledge },
    stacks: { ...prev.stacks },
    discardPile: [...prev.discardPile],
    history: [...prev.history],
  };
  const me = state.currentPlayer;
  const turn = state.turn;

  if (action.type === 'clue') {
    const touched = clueTouches(state, action.target, action.clue);
    const historyIndex = state.history.length;
    for (const order of state.hands[action.target]!) {
      const k = state.knowledge[order]!;
      state.knowledge[order] = { ...k, possibleSuits: [...k.possibleSuits], possibleRanks: [...k.possibleRanks], touchedBy: [...k.touchedBy] };
      updateKnowledge(state.config, state.knowledge[order]!, action.clue, touched.includes(order), historyIndex);
    }
    state.clueTokens -= 1;
    state.history.push({ type: 'clue', turn, player: me, target: action.target, clue: action.clue, touched });
  } else {
    const hand = state.hands[me]!;
    const slot = hand.indexOf(action.cardOrder);
    hand.splice(slot, 1);
    const card = state.cards[action.cardOrder]!;

    if (action.type === 'play') {
      const success = isPlayable(state, card);
      if (success) {
        state.stacks[card.suit] = card.rank;
        if (card.rank === 5 && state.clueTokens < state.config.maxClueTokens) state.clueTokens += 1;
      } else {
        state.strikes += 1;
        state.discardPile.push(card.order);
      }
      const drew = drawCard(state, me);
      state.history.push({ type: 'play', turn, player: me, card: { ...card }, slot, success, drew });
    } else {
      state.discardPile.push(card.order);
      state.clueTokens += 1;
      const drew = drawCard(state, me);
      state.history.push({ type: 'discard', turn, player: me, card: { ...card }, slot, drew });
    }
  }

  advanceTurn(state);
  return state;
}

function updateKnowledge(
  config: GameConfig,
  k: CardKnowledge,
  clue: Clue,
  touched: boolean,
  historyIndex: number,
): void {
  if (clue.kind === 'suit') {
    // A color clue touches its own color and every rainbow card.
    const matches = (s: SuitId) => s === clue.suit || isRainbow(config, s);
    k.possibleSuits = k.possibleSuits.filter((s) => (touched ? matches(s) : !matches(s)));
  } else {
    k.possibleRanks = touched ? k.possibleRanks.filter((r) => r === clue.rank) : k.possibleRanks.filter((r) => r !== clue.rank);
  }
  if (touched) {
    k.clued = true;
    k.touchedBy.push(historyIndex);
  }
}

function advanceTurn(state: GameState): void {
  state.turn += 1;

  // The final round: once the last card is drawn, every player (including the
  // one who drew it) gets exactly one more turn.
  if (state.turnsLeft !== null) {
    state.turnsLeft -= 1;
  } else if (state.drawPile.length === 0) {
    state.turnsLeft = state.config.numPlayers;
  }

  if (state.strikes >= state.config.maxStrikes) state.status = 'strikeout';
  else if (score(state) === maxPossibleScore(state.config)) state.status = 'perfect';
  else if (state.turnsLeft === 0) state.status = 'deck-out';

  state.currentPlayer = (state.currentPlayer + 1) % state.config.numPlayers;
}

/** Rebuilds a game from its setup and the list of actions taken. */
export function replay(setup: GameSetup, actions: Action[]): GameState {
  return actions.reduce(applyAction, createGame(setup));
}
