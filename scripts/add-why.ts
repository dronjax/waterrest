// Why each move of a published deal was made, for the app's timeline: the table's own note
// (games/*.json) and the rules' reason for that move (the bot's explanation of the move actually
// played, when it lists it). Cached in archive/why.json per deal; only new or longer deals are
// computed. The app build copies the deals it needs into app/why.json.
//
//   node scripts/add-why.ts
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { actionKey, applyAction, replay } from '../src/index.ts';
import { recommend } from '../src/conventions.ts';
import type { Action, Puzzle } from '../src/index.ts';

type Why = [string, string][];
const path = 'archive/why.json';
const cache: Record<string, Why> = (() => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; } })();
const dealOf = (id: string) => /^\d+p-[a-z]+-s\d+/.exec(id)?.[0] ?? null;

// The moves we need per deal: the longest puzzle (its moves plus what came after).
const need = new Map<string, { p: Puzzle; actions: Action[] }>();
for (const f of readdirSync('samples').filter((f) => f.endsWith('.json'))) {
  for (const p of JSON.parse(readFileSync(`samples/${f}`, 'utf8')) as Puzzle[]) {
    const d = dealOf(p.id); if (!d) continue;
    const actions = [...p.actions, ...(p.future ?? [])];
    if (!need.has(d) || need.get(d)!.actions.length < actions.length) need.set(d, { p, actions });
  }
}
// Table games: the whole game and the table's notes.
const tables = new Map<string, { actions: Action[]; notes: string[] }>();
for (const f of readdirSync('games').filter((f) => f.endsWith('.json'))) {
  const t = JSON.parse(readFileSync(`games/${f}`, 'utf8'));
  if (!Array.isArray(t.moves)) continue;
  const d = `${t.players}p-${t.rainbow ? 'rainbow' : 'std'}-s${t.seed}`;
  if (!tables.has(d) || tables.get(d)!.actions.length < t.moves.length)
    tables.set(d, { actions: t.moves.map((m: { action: Action }) => m.action), notes: t.moves.map((m: { note?: string }) => (m.note ?? '').replace(/\s*\(bot\)\s*$/, '')) });
}

let done = 0;
for (const [d, { p, actions: fromPuzzles }] of need) {
  const table = tables.get(d);
  const actions = table && table.actions.length >= fromPuzzles.length ? table.actions : fromPuzzles;
  if ((cache[d]?.length ?? 0) >= actions.length) continue;
  const started = Date.now();
  const why: Why = [];
  let g = replay(p.setup as never, []);
  for (let i = 0; i < actions.length && g.status === 'ongoing'; i++) {
    const m = recommend(g).find((r) => actionKey(r.action) === actionKey(actions[i]!));
    why.push([table?.notes[i] ?? '', m ? m.reason.replace(/\s+/g, ' ').trim() : '']);
    g = applyAction(g, actions[i]!);
  }
  cache[d] = why;
  writeFileSync(path, JSON.stringify(cache).replace(/\],"/g, '],\n"'));
  console.log(`${d}: ${why.length} moves in ${((Date.now() - started) / 1000).toFixed(0)}s (${++done})`);
}
console.log(`why.json: ${Object.keys(cache).length} deals`);
