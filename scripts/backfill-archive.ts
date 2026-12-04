// One-off: adds every puzzle code published before codes came from positions.
// Those older codes were a hash of the puzzle id; when an id was reused, the most
// recent version of it wins (that's the position the code last showed).
// Usage: node scripts/backfill-archive.ts
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { codeOf, encodeActions } from '../src/index.ts';
import type { ArchivedPosition, Puzzle } from '../src/index.ts';

const path = 'archive/positions.json';
const archive: Record<string, ArchivedPosition> = (() => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; } })();
const revs = execSync('git log --format=%H --reverse -- app/puzzles.json', { encoding: 'utf8' }).trim().split('\n');
let added = 0;
for (const rev of revs) {
  let ps: Puzzle[];
  try { ps = JSON.parse(execSync(`git show ${rev}:app/puzzles.json`, { encoding: 'utf8', maxBuffer: 1 << 28 })); } catch { continue; }
  for (const p of ps) {
    const code = codeOf(p.id);
    if (!archive[code]) added++;
    archive[code] = { i: p.id, a: encodeActions(p.actions), v: p.viewer };
  }
}
writeFileSync(path, JSON.stringify(archive, null, 0).replace(/},"/g, '},\n"'));
console.log(`${revs.length} published sets, ${added} legacy codes, ${Object.keys(archive).length} in the archive`);
