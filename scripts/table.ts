/**
 * Table games: a human decides every seat's move, the bot comments.
 *
 *   node scripts/table.ts new <name> [--players 4] [--rainbow] [--seed N]
 *   node scripts/table.ts move <name> "P0 clue red to P2" ["why"]
 *   node scripts/table.ts move <name> "P1 play 3"       (slot 1 = newest)
 *   node scripts/table.ts move <name> "P2 discard 4"
 *   node scripts/table.ts undo <name>
 *   node scripts/table.ts show <name>
 *   node scripts/table.ts bot <name>                    (bot's ranking for the seat to move)
 *
 * Games live in games/<name>.json.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  analyzeGame, cardCandidates,
  applyAction, cardName, chopOf, createGame, describeAction, exposedChop, recommend, replay, RAINBOW_VARIANT, score,
} from '../src/index.ts';
import type { Action, GameState } from '../src/index.ts';

interface TableGame { players: number; rainbow: boolean; seed: number; moves: Array<{ action: Action; note?: string }> }

const [cmd, name, ...rest] = process.argv.slice(2);
if (!cmd || !name) throw new Error('usage: table.ts <new|move|undo|show|bot> <name> ...');
const file = new URL(`../games/${name}.json`, import.meta.url);

function setupOf(t: TableGame) {
  return { numPlayers: t.players, seed: t.seed, config: t.rainbow ? RAINBOW_VARIANT : undefined };
}
function load(): TableGame { return JSON.parse(readFileSync(file, 'utf8')); }
function save(t: TableGame) {
  mkdirSync(new URL('../games/', import.meta.url), { recursive: true });
  writeFileSync(file, JSON.stringify(t, null, 1) + '\n');
}
function stateOf(t: TableGame): GameState { return replay(setupOf(t), t.moves.map((m) => m.action)); }

function show(g: GameState) {
  const stacks = g.config.suits.map((s) => `${s} ${g.stacks[s] ?? 0}`).join(', ');
  if (g.status !== 'ongoing') console.log(`Game over (${g.status}): ${score(g)} points after ${g.history.length} turns`);
  else console.log(`Turn ${g.history.length + 1}: P${g.currentPlayer} to move | clues ${g.clueTokens} | strikes ${g.strikes} | deck ${g.drawPile.length}`);
  console.log(`Stacks: ${stacks}`);
  const gone = g.discardPile.map((o) => cardName(g.cards[o]!));
  if (gone.length) console.log(`Discarded: ${gone.join(', ')}`);
  for (let p = 0; p < g.config.numPlayers; p++) {
    const chop = chopOf(g, p);
    const cards = g.hands[p]!.map((o, i) => {
      const k = g.knowledge[o]!;
      return `${i + 1}:${cardName(g.cards[o]!)}${k.clued ? '*' : ''}${o === chop ? '(chop)' : ''}`;
    });
    console.log(`  P${p}: ${cards.join('  ')}${exposedChop(g, p) ? '   [exposed chop]' : ''}`);
  }
}

function parse(g: GameState, text: string): Action {
  const t = text.trim().toLowerCase().replace(/\s+/g, ' ');
  const m = t.match(/^p(\d) (clue|play|discard) (.+)$/);
  if (!m) throw new Error(`can't read "${text}"`);
  if (+m[1]! !== g.currentPlayer) throw new Error(`it's P${g.currentPlayer}'s turn, not P${m[1]}`);
  const hand = g.hands[g.currentPlayer]!;
  if (m[2] === 'clue') {
    const c = m[3]!.match(/^(\w+) to p(\d)$/);
    if (!c) throw new Error(`clue should look like "clue red to P2"`);
    const v = c[1]!;
    const clue = /^[1-5]$/.test(v) ? { kind: 'rank' as const, rank: +v as 1 | 2 | 3 | 4 | 5 } : { kind: 'suit' as const, suit: v as never };
    return { type: 'clue', target: +c[2]!, clue };
  }
  const slot = +(m[3]!.replace(/^slot /, ''));
  const o = hand[slot - 1];
  if (o === undefined) throw new Error(`no slot ${slot}`);
  return { type: m[2] as 'play' | 'discard', cardOrder: o };
}

function ranking(g: GameState, n = 5) {
  for (const m of recommend(g).slice(0, n)) {
    console.log(`  ${Math.round(m.score).toString().padStart(4)} ${m.kind.padEnd(13)} ${describeAction(g, m.action)} | ${m.reason}`);
  }
}

if (cmd === 'new') {
  if (existsSync(file)) throw new Error(`games/${name}.json exists`);
  const opt = (k: string) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : undefined; };
  const t: TableGame = { players: +(opt('--players') ?? 4), rainbow: rest.includes('--rainbow'), seed: +(opt('--seed') ?? Math.floor(Math.random() * 1e6)), moves: [] };
  createGame(setupOf(t));
  save(t);
  show(stateOf(t));
} else if (cmd === 'move') {
  const t = load();
  const g = stateOf(t);
  const action = parse(g, rest[0] ?? '');
  const top = recommend(g);
  const key = JSON.stringify(action);
  const mine = top.find((m) => JSON.stringify(m.action) === key);
  const best = top[0]!;
  const what = action.type === 'clue' ? describeAction(g, action) : `${describeAction(g, action)} (${cardName(g.cards[action.cardOrder]!)})`;
  console.log(`Move ${t.moves.length + 1}: P${g.currentPlayer} ${what}`);
  if (mine && JSON.stringify(best.action) === key) console.log(`  bot agrees (${best.kind}, ${Math.round(best.score)})`);
  else {
    console.log(`  bot DISAGREES. yours: ${mine ? `${mine.kind} ${Math.round(mine.score)} | ${mine.reason}` : 'not ranked'}`);
    ranking(g, 4);
  }
  t.moves.push({ action, ...(rest[1] ? { note: rest[1] } : {}) });
  save(t);
  const after = applyAction(g, action);
  if (action.type !== 'clue') {
    const h = after.history[after.history.length - 1]!;
    if (h.type === 'play' && !h.success) console.log('  STRIKE');
  }
  show(after);
} else if (cmd === 'undo') {
  const t = load(); t.moves.pop(); save(t); show(stateOf(t));
} else if (cmd === 'show') {
  show(stateOf(load()));
} else if (cmd === 'state') {
  // Compact board state for the chat widget.
  const g = stateOf(load());
  console.log(JSON.stringify({
    turn: g.currentPlayer, clues: g.clueTokens, strikes: g.strikes, deck: g.drawPile.length, move: g.history.length + 1,
    stacks: Object.fromEntries(g.config.suits.map((x) => [x, g.stacks[x] ?? 0])),
    hands: g.hands.map((h) => h.map((o) => [g.cards[o]!.suit, g.cards[o]!.rank])),
    clued: g.hands.map((h) => h.flatMap((o, i) => (g.knowledge[o]!.clued ? [i] : []))),
    chop: g.hands.map((h, p) => h.indexOf(chopOf(g, p) ?? -1)),
    // What each owner knows from clues alone: a suit/rank when only one is left, else null.
    known: g.hands.map((h) => h.map((o) => {
      const k = g.knowledge[o]!;
      return [k.possibleSuits.length === 1 ? k.possibleSuits[0] : null, k.possibleRanks.length === 1 ? k.possibleRanks[0] : null];
    })),
    gone: g.discardPile.map((o) => cardName(g.cards[o]!)),
    // The current player's read of their own hand (conventions included): candidate ids, top weight first.
    read: (() => {
      const p = g.currentPlayer, notes = analyzeGame(g, p);
      return g.hands[p]!.map((o) => cardCandidates(g, o, p, notes)
        .sort((a, b) => b.weight - a.weight).map((c) => [c.id.suit, c.id.rank, c.weight]));
    })(),
  }));
} else if (cmd === 'cand') {
  // What the current player believes each of their own cards can be.
  const g = stateOf(load());
  const p = rest[0] ? +rest[0] : g.currentPlayer;
  const notes = analyzeGame(g, p);
  g.hands[p]!.forEach((o, i) => {
    const c = cardCandidates(g, o, p, notes).map((x) => JSON.stringify(x));
    const n = notes.get(o);
    console.log(`slot ${i + 1} (${cardName(g.cards[o]!)}): ${c.join(', ')}${n ? `  [note: ${JSON.stringify(n).slice(0, 80)}]` : ''}`);
  });
} else if (cmd === 'bot') {
  ranking(stateOf(load()), 8);
}
