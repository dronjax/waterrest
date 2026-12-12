// Rebuilds the web app: compiles the engine for the browser, merges the
// puzzle sets in samples/ into app/puzzles.json, and inlines the card art.
// Usage: npm run build:app   (after generating puzzles into samples/)
import { execSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { actionKey, encodeActions, positionCode } from '../src/index.ts';
import type { ArchivedPosition, Puzzle } from '../src/index.ts';

rmSync('app/engine', { recursive: true, force: true });
execSync('npx tsc -p tsconfig.app.json', { stdio: 'inherit' });

const seen = new Set<string>();
const all: Puzzle[] = [];
for (const f of readdirSync('samples').filter((f) => f.endsWith('.json')).sort()) {
  for (const p of JSON.parse(readFileSync(`samples/${f}`, 'utf8')) as Puzzle[]) {
    if (!seen.has(p.id)) { seen.add(p.id); all.push(p); }
  }
}
// Easy first, and within each difficulty, alternate categories.
const out: Puzzle[] = [];
for (const d of [...new Set(all.map((p) => p.difficulty))].sort()) {
  const by = new Map<string, Puzzle[]>();
  for (const p of all.filter((p) => p.difficulty === d)) by.set(p.category, [...(by.get(p.category) ?? []), p]);
  const lists = [...by.values()];
  while (lists.some((l) => l.length)) for (const l of lists) if (l.length) out.push(l.shift()!);
}
// Codes come from the position; every published position goes into the archive (append-only),
// so a code keeps opening the same position after the puzzles are regenerated.
mkdirSync('archive', { recursive: true });
const archivePath = 'archive/positions.json';
const archive: Record<string, ArchivedPosition> = (() => {
  try { return JSON.parse(readFileSync(archivePath, 'utf8')); } catch { return {}; }
})();
const codes = new Set<string>();
for (const p of out) {
  p.code = positionCode(p.id, p.actions);
  if (codes.has(p.code)) throw new Error(`two puzzles share the code ${p.code}`);
  codes.add(p.code);
  const entry = { i: p.id, a: encodeActions(p.actions), v: p.viewer };
  const old = archive[p.code];
  if (old && (old.i !== entry.i || old.a !== entry.a)) throw new Error(`code ${p.code} already names another position`);
  archive[p.code] = entry;
}
writeFileSync(archivePath, JSON.stringify(archive, null, 0).replace(/},"/g, '},\n"'));
// Partial credit from scripts/also-good.ts: moves that play out as well as the answer.
const playouts: Record<string, { answer: string; alsoGood: string[] }> = (() => {
  try { return JSON.parse(readFileSync('archive/playouts.json', 'utf8')); } catch { return {}; }
})();
for (const p of out) {
  const e = playouts[p.id];
  if (e && p.answers[0] && e.answer === actionKey(p.answers[0]) && e.alsoGood.length) p.alsoGood = e.alsoGood;
}
writeFileSync('app/archive.json', JSON.stringify(archive));
// Why each move was made (scripts/add-why.ts), for the deals in the app.
{
  const why: Record<string, unknown> = (() => { try { return JSON.parse(readFileSync('archive/why.json', 'utf8')); } catch { return {}; } })();
  const deals = new Set(out.map((p) => /^\d+p-[a-z]+-s\d+/.exec(p.id)?.[0]).filter(Boolean) as string[]);
  // The table's notes, without our asides about the bot (they date quickly).
  const clean = (t: string) => t.replace(/\s*\((?:disputed|bot)[^)]*\)/gi, '')
    .split(/(?<=[.!?])\s+/).filter((x) => !/\b(bot|bots)\b/i.test(x)).join(' ').trim();
  writeFileSync('app/why.json', JSON.stringify(Object.fromEntries(Object.entries(why).filter(([d]) => deals.has(d))
    .map(([d, w]) => [d, (w as [string, string][]).map(([t, r]) => [clean(t), r])]))));
}
writeFileSync('app/puzzles.json', JSON.stringify(out));

const pwa = `<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon-192.png">
<link rel="apple-touch-icon" href="icon-192.png">
<meta name="apple-mobile-web-app-capable" content="yes">
`;
const html = readFileSync('app-src/shell.html', 'utf8')
  .replace('<!--SPRITE-->', readFileSync('app-src/sprite.svg', 'utf8'))
  .replace('<!--PWA-->\n', pwa)
  .replace('<script type="module" src="app.js"></script>', `<script type="module" src="app.js"></script>
<script>if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));</script>`);
writeFileSync('app/index.html', html);

// The Claude-hosted page can't run a service worker, so it gets a plain copy.
mkdirSync('build/claude', { recursive: true });
writeFileSync('build/claude/index.html', readFileSync('app-src/shell.html', 'utf8')
  .replace('<!--SPRITE-->', readFileSync('app-src/sprite.svg', 'utf8'))
  .replace('<!--PWA-->\n', ''));
console.log(`Built app/ with ${out.length} puzzles`);
