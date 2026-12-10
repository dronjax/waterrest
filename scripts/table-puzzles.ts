/**
 * Turn a table game into puzzles: every position where the table's move is the bot's best
 * move and the choice is a real decision (a clue, bluff, bridge, save or a deliberate discard,
 * with a clear gap to the next idea) becomes a puzzle.
 *
 *   node scripts/table-puzzles.ts <name> [--out samples/puzzles-table-<name>.json]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { encodeActions, puzzleFromArchive, positionCode, RAINBOW_VARIANT, replay, actionKey } from '../src/index.ts';
import type { Puzzle } from '../src/index.ts';

const [name, ...rest] = process.argv.slice(2);
if (!name) throw new Error('usage: table-puzzles.ts <name>');
const t = JSON.parse(readFileSync(new URL(`../games/${name}.json`, import.meta.url), 'utf8'));
const out = rest[rest.indexOf('--out') + 1] && rest.includes('--out') ? rest[rest.indexOf('--out') + 1]! : `samples/puzzles-table-${name}.json`;
const deal = `${t.players}p-${t.rainbow ? 'rainbow' : 'std'}-s${t.seed}`;
const actions = t.moves.map((m: { action: unknown }) => m.action);
const interesting = new Set(['play-clue', 'bluff-clue', 'bridge', 'save', 'trash-clue', 'discard-chop', 'stall', 'gentleman', 'positional', 'sarcastic', 'scream']);
const puzzles: Puzzle[] = [];

for (let k = 0; k < actions.length; k++) {
  const before = actions.slice(0, k);
  const state = replay({ numPlayers: t.players, seed: t.seed, config: t.rainbow ? RAINBOW_VARIANT : undefined }, before);
  if (state.status !== 'ongoing') break;
  const id = `${deal}-t${k}`;
  const full = puzzleFromArchive('WR-TABLE', { i: id, a: encodeActions(before), v: state.currentPlayer }, { rainbow: RAINBOW_VARIANT as never });
  const mine = actionKey(actions[k]);
  if (!full.answers.some((a) => actionKey(a) === mine)) continue; // the bot disagrees: not a puzzle
  if (!interesting.has(full.category)) continue;
  const best = full.ranking[0]!;
  const other = full.ranking.find((m) => !full.answers.some((a) => actionKey(a) === actionKey(m.action)));
  if (other && best.score - other.score < 3) continue; // no clear answer
  const note = t.moves[k].note as string | undefined;
  puzzles.push({
    ...full,
    retired: undefined,
    code: positionCode(id, before),
    difficulty: other && best.score - other.score < 10 ? 4 : 3,
    verified: `From a table game played move by move${note ? ` (the table's reasoning: ${note})` : ''}. `,
    future: actions.slice(k, k + 8),
  });
}
writeFileSync(out, JSON.stringify(puzzles, null, 1) + '\n');
console.log(`${puzzles.length} puzzles from ${name} → ${out}`);
for (const p of puzzles) console.log(`  ${p.code} t${p.source.turn} P${p.viewer} ${p.category}: ${p.ranking[0]!.reason.slice(0, 90)}`);

