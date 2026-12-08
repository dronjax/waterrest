/**
 * Partial credit, worked out ahead of time: for each published puzzle, play the answer and the
 * closest other moves forward in sampled deals (from the solver's seat, bots playing by the
 * rules). A move that does at least as well as the answer, with no more strikes, is "also good".
 * Results are cached in archive/playouts.json by puzzle id and answer, so only new puzzles cost time.
 *
 *   node scripts/also-good.ts            (after build-app; then run build-app again to ship it)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { actionKey, loadPuzzle, playOut } from '../src/index.ts';
import type { Puzzle } from '../src/index.ts';

const cachePath = 'archive/playouts.json';
type Entry = { answer: string; alsoGood: string[]; points: Record<string, number> };
const cache: Record<string, Entry> = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
const puzzles = JSON.parse(readFileSync('app/puzzles.json', 'utf8')) as Puzzle[];

let done = 0;
for (const p of puzzles) {
  const answerKey = actionKey(p.answers[0]!);
  if (cache[p.id]?.answer === answerKey) continue;
  const keys = new Set(p.answers.map(actionKey));
  const answers = p.ranking.filter((m) => keys.has(actionKey(m.action)));
  const others = p.ranking.filter((m) => !keys.has(actionKey(m.action)) && m.score > 0 && m.kind !== 'fill-in-clue').slice(0, 4);
  const results = playOut(loadPuzzle(p), [...answers, ...others], { samples: 6 });
  const best = results.filter((r) => keys.has(actionKey(r.action))).sort((a, b) => b.value - a.value)[0]!;
  const alsoGood = results
    .filter((r) => !keys.has(actionKey(r.action)) && r.value >= best.value && r.strikes <= best.strikes + 1e-9)
    .map((r) => actionKey(r.action));
  cache[p.id] = { answer: answerKey, alsoGood, points: Object.fromEntries(results.map((r) => [actionKey(r.action), +r.points.toFixed(2)])) };
  done++;
  if (done % 5 === 0) writeFileSync(cachePath, JSON.stringify(cache));
  console.log(`${p.code} ${p.id}: ${alsoGood.length ? `also good: ${alsoGood.join(', ')}` : 'answer only'}`);
}
writeFileSync(cachePath, JSON.stringify(cache));
console.log(`${done} puzzles played out; ${Object.values(cache).filter((e) => e.alsoGood.length).length} have an also-good move`);
