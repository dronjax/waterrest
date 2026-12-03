// Usage: node scripts/generate-puzzles.ts [--count 50] [--players 2,3,4] [--rainbow]
//          [--only bridge,save] [--seed 1] [--out puzzles.json] [--preview 3]
import { writeFileSync } from 'node:fs';
import { generatePuzzles, RAINBOW_VARIANT, renderPuzzle, type MoveKind } from '../src/index.ts';

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
};

const count = Number(opt('count', '50'));
const numPlayers = opt('players', '2,3,4').split(',').map(Number);
const rainbow = args.includes('--rainbow');
const out = opt('out', 'puzzles.json');
const preview = Number(opt('preview', '0'));

const started = Date.now();
const puzzles = generatePuzzles({
  count,
  numPlayers,
  config: rainbow ? RAINBOW_VARIANT : undefined,
  startSeed: Number(opt('seed', '1')),
  categories: args.includes('--only') ? (opt('only', '').split(',') as MoveKind[]) : undefined,
  onProgress: (found, games) => process.stderr.write(`\r${found}/${count} puzzles from ${games} games`),
});
process.stderr.write('\n');

writeFileSync(out, JSON.stringify(puzzles, null, 1));

const tally = (f: (p: (typeof puzzles)[number]) => string | number) =>
  Object.entries(puzzles.reduce<Record<string, number>>((m, p) => ((m[f(p)] = (m[f(p)] ?? 0) + 1), m), {}))
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');
console.log(`Wrote ${puzzles.length} puzzles to ${out} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log(`By category: ${tally((p) => p.category)}`);
console.log(`By difficulty: ${tally((p) => p.difficulty)}`);
console.log(`By players: ${tally((p) => `${p.setup.numPlayers}p`)}`);
for (const p of puzzles.slice(0, preview)) console.log('\n' + renderPuzzle(p, { showAnswer: true }));
