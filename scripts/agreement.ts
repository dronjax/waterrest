/**
 * How often the bot picks the move we made at the table.
 *
 *   node scripts/agreement.ts            # all table games in games/ (g2, g3, ...)
 *   node scripts/agreement.ts g3 -v      # one game, listing the moves the bot disagrees with
 *
 * "Strong" disagreement: our move isn't in the bot's list, or scores 20+ below its pick.
 * Track this after every bot change: a fix should raise agreement without lowering the benchmark.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { replay, recommend, describeAction, applyAction, RAINBOW_VARIANT } from '../src/index.ts';

const args = process.argv.slice(2);
const verbose = args.includes('-v');
const names = args.filter((a) => !a.startsWith('-'));
const games = names.length > 0 ? names : readdirSync('games').filter((f) => /^g\d+\.json$/.test(f)).map((f) => f.replace('.json', ''));

let allN = 0, allSame = 0;
for (const name of games) {
  const t = JSON.parse(readFileSync(`games/${name}.json`, 'utf8'));
  const setup = { numPlayers: t.players, seed: t.seed, config: t.rainbow ? RAINBOW_VARIANT : undefined };
  let g = replay(setup, []);
  let same = 0, top3 = 0, strong = 0, n = 0;
  const notes: string[] = [];
  t.moves.forEach((m: { action: Parameters<typeof applyAction>[1]; note?: string }, i: number) => {
    // Moves the bot filled in (marked "(bot)" in the note) aren't the table's choices: skip them.
    if (/\(bot\)/.test(m.note ?? '')) { g = applyAction(g, m.action); return; }
    n++;
    const rs = recommend(g);
    const mine = describeAction(g, m.action);
    const at = rs.findIndex((r) => describeAction(g, r.action) === mine);
    if (at === 0) same++;
    if (at >= 0 && at < 3) top3++;
    if (at < 0 || rs[0]!.score - rs[at]!.score >= 20) {
      strong++;
      notes.push(`  ${i + 1} P${g.currentPlayer} ${mine} [${at < 0 ? '—' : Math.round(rs[at]!.score)}] vs bot ${describeAction(g, rs[0]!.action)} [${Math.round(rs[0]!.score)}]`);
    }
    g = applyAction(g, m.action);
  });
  allN += n; allSame += same;
  console.log(`${name}: ${n} moves, bot agrees ${same} (${Math.round((100 * same) / n)}%), our move in its top 3 ${top3}, strong disagreements ${strong}`);
  if (verbose) console.log(notes.join('\n'));
}
if (games.length > 1) console.log(`all: ${Math.round((100 * allSame) / allN)}% agreement over ${allN} moves`);
