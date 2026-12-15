// Renders a stretch of a game, move by move, as one self-contained HTML widget: stacks, every hand
// with what each holder thinks each card is, the move about to happen, the table's note, and an
// optional caption per turn. For reviewing a disagreement with the bot.
//
//   node scripts/sequence.ts --game g2 --from 41 --to 55 [--focus 33] [--captions notes.json] [--out seq.html]
//   node scripts/sequence.ts --selfplay 4r237 --from 8 --to 23 ...      (bot self-play: players, r = rainbow, seed)
//   node scripts/sequence.ts --puzzle WR-S79M8Q --from 0 --to 8 ...     (a shipped puzzle's history)
//
// --from / --to are action indexes (the board before action N is "turn N+1"). --focus is a card order
// whose label is drawn in bold. Captions: {"<index>": "text"} shown under that turn's move. The output
// is a plain HTML fragment (no <html>/<body>), ready for an inline widget; the script prints its size.
import { readFileSync, writeFileSync } from 'node:fs';
import { RAINBOW_VARIANT, applyAction, cardName, chopOf, createGame, replay } from '../src/index.ts';
import { analyzeGame, bridgeDuty, cardCandidates, recommend } from '../src/conventions.ts';
import type { Action, GameState } from '../src/index.ts';

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const SUITS = ['red', 'yellow', 'green', 'blue', 'purple', 'rainbow'];

// The game: a table game from games/, or a bot self-play run.
let players: number, seed: number, rainbow: boolean, moves: { action: Action; note?: string }[];
let setup: Parameters<typeof replay>[0] | null = null;
const label = arg('selfplay') || arg('puzzle') ? 'Bot' : 'Table note';
if (arg('selfplay')) {
  const m = /^(\d)([rs])(\d+)$/.exec(arg('selfplay')!);
  if (!m) throw new Error('--selfplay like 4r237 (players, r/s, seed)');
  [players, rainbow, seed] = [+m[1]!, m[2] === 'r', +m[3]!];
  let g = createGame({ numPlayers: players, seed, config: rainbow ? RAINBOW_VARIANT : undefined });
  moves = [];
  const upto = +(arg('to') ?? 0) + 1;
  while (g.status === 'ongoing' && moves.length < upto) {
    const r = recommend(g)[0]!;
    moves.push({ action: r.action, note: r.reason.replace(/\.$/, '') });
    g = applyAction(g, r.action);
  }
} else if (arg('puzzle')) {
  // A shipped puzzle's history, with the bot's reasons cached for its deal.
  const P = JSON.parse(readFileSync(new URL('../app/puzzles.json', import.meta.url), 'utf8')).find((p: { code: string }) => p.code === arg('puzzle'));
  if (!P) throw new Error(`no puzzle ${arg('puzzle')}`);
  const why = JSON.parse(readFileSync(new URL('../archive/why.json', import.meta.url), 'utf8'));
  const deal = /^\d+p-[a-z]+-s\d+/.exec(P.id)![0];
  [players, seed, rainbow] = [P.setup.numPlayers, P.setup.seed, !!P.setup.config?.suits?.includes('rainbow')];
  setup = P.setup;
  moves = P.actions.map((action: Action, i: number) => ({ action, note: (why[deal]?.[i]?.[1] ?? '').replace(/\.$/, '') }));
} else {
  const t = JSON.parse(readFileSync(new URL(`../games/${arg('game')}.json`, import.meta.url), 'utf8'));
  [players, seed, rainbow, moves] = [t.players, t.seed, t.rainbow !== false, t.moves];
}
const from = +(arg('from') ?? 0), to = +(arg('to') ?? moves.length);
const focus = arg('focus') !== undefined ? +arg('focus')! : -1;
const captions: Record<string, string> = arg('captions') ? JSON.parse(readFileSync(arg('captions')!, 'utf8')) : {};
const at = (n: number): GameState => replay(setup ?? { numPlayers: players, seed, config: rainbow ? RAINBOW_VARIANT : undefined }, moves.slice(0, n).map((m) => m.action));

// What a card's holder thinks it is, in a few characters.
function thinks(g: GameState): Map<number, string> {
  const short = (id: { suit: string; rank: number }) => (id.suit === 'rainbow' ? 'm' : id.suit[0]) + id.rank;
  const ini = (s: string) => (s === 'rainbow' ? 'm' : s[0]);
  const shape = (cs: { suit: string; rank: number }[]) => {
    const live = cs.filter((x) => (g.stacks[x.suit] ?? 0) < x.rank);
    const use = live.length ? live : cs;
    const ranks = [...new Set(use.map((x) => x.rank))].sort();
    const suits = [...new Set(use.map((x) => x.suit))];
    const all = Object.keys(g.stacks).filter((x) => (g.stacks[x] ?? 0) < 5);
    const rk = ranks.length === 5 ? '' : ranks.length > 2 && ranks.at(-1)! - ranks[0]! === ranks.length - 1 ? `${ranks[0]}–${ranks.at(-1)}` : ranks.join(',');
    const missing = all.filter((x) => !suits.includes(x));
    const su = suits.length === all.length ? '' : suits.length <= 3 ? suits.map(ini).join('/') : `not ${missing.map(ini).join('/')}`;
    return [su, rk].filter(Boolean).join(' · ') || '?';
  };
  const out = new Map<number, string>();
  g.hands.forEach((h, p) => {
    const notes = analyzeGame(g, p);
    const duty = bridgeDuty({ ...g, currentPlayer: p }, analyzeGame({ ...g, currentPlayer: p }, p));
    for (const o of h) {
      const cs = cardCandidates(g, o, p, notes, [p]).map((x) => x.id);
      let t = '?';
      if (duty && duty.cardOrder === o) t = 'blind ' + short(duty.needed);
      else if (cs.length > 0) {
        const live = cs.filter((x) => (g.stacks[x.suit] ?? 0) < x.rank);
        const deadToo = live.length > 0 && live.length < cs.length;
        t = live.length > 0 && live.length <= 3 ? live.map(short).join('/') + (deadToo ? ' or trash' : '') : cs.length <= 3 ? cs.map(short).join('/') : shape(cs);
        if (cs.every((x) => (g.stacks[x.suit] ?? 0) + 1 === x.rank)) t = 'play ' + t;
        else if (cs.every((x) => (g.stacks[x.suit] ?? 0) >= x.rank)) t = 'trash';
      }
      out.set(o, t);
    }
  });
  return out;
}

const steps: unknown[] = [];
let handSize = 4;
for (let n = from; n <= to && n <= moves.length; n++) {
  const g = at(n);
  handSize = Math.max(...g.hands.map((h) => h.length), 1);
  const th = thinks(g);
  const m = n < to ? moves[n] : undefined;
  let mv = '', hl: number[] = [];
  if (m && g.status === 'ongoing') {
    const a = m.action, P = g.currentPlayer;
    if (a.type === 'clue') {
      const v = a.clue.kind === 'rank' ? a.clue.rank : a.clue.suit;
      hl = g.hands[a.target]!.filter((o) => { const c = g.cards[o]!; return a.clue.kind === 'rank' ? c.rank === a.clue.rank : c.suit === a.clue.suit || c.suit === 'rainbow'; });
      mv = `P${P} clues ${v} to P${a.target}, touching ${hl.map((o) => cardName(g.cards[o]!)).join(' and ')}.`;
    } else {
      hl = [a.cardOrder];
      const c = g.cards[a.cardOrder]!;
      const ok = a.type === 'play' && (g.stacks[c.suit] ?? 0) + 1 === c.rank;
      mv = `P${P} ${a.type === 'play' ? (ok ? 'plays' : 'plays (and bombs)') : 'discards'} the ${cardName(c)}.`;
    }
    if (m.note) mv += ` ${label}: ${m.note.replace(/\.$/, '')}.`;
  }
  steps.push({
    t: g.history.length + 1, p: g.currentPlayer, c: g.clueTokens, x: g.strikes, d: g.drawPile.length,
    st: g.config.suits.map((s) => g.stacks[s] ?? 0),
    h: g.hands.map((h, p) => { const chop = chopOf(g, p); return h.map((o) => [SUITS.indexOf(g.cards[o]!.suit), g.cards[o]!.rank, (g.knowledge[o]!.clued ? 1 : 0) + (o === chop ? 2 : 0), th.get(o), o]); }),
    mv, ex: captions[String(n)] ?? '', hl,
  });
}

const html = `<style>.bd{display:grid;gap:6px}.rw{display:grid;grid-template-columns:30px repeat(${handSize},minmax(0,1fr));gap:6px;align-items:center}.cd{position:relative;border-radius:8px;padding:5px 0 4px;text-align:center}.cd b{display:block;font-size:20px;font-weight:500;line-height:1.1}.cd s{text-decoration:none;display:block;font-size:10px}.cd u{text-decoration:none;display:block;margin-top:3px;padding-top:2px;border-top:0.5px dashed;font-size:10px;line-height:1.2;min-height:12px}.cd.hl{box-shadow:0 0 0 2.5px var(--text-accent)}.cd.fo u{font-weight:600}.st{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:5px}.st div{border-radius:6px;padding:2px 0;text-align:center;font-size:13px;font-weight:500}.sq-t{min-width:30px}.sq-t.on{background:var(--fill-accent);color:#fff}</style>
<div><div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-bottom:8px"><button id="pv">‹</button><span id="tb" style="display:contents"></span><button id="nx">›</button></div>
<div id="cap" style="min-height:70px;font-size:13px;line-height:1.45;margin-bottom:8px"></div><div id="bd" class="bd"></div>
<div style="font-size:11px;color:var(--text-muted);margin-top:8px">${arg('selfplay') ? `Bot self-play, ${players} players${rainbow ? ', rainbow' : ''}, seed ${seed} · ` : ''}Thick border = clued · dashed outline = chop · blue ring = the cards the next move uses · under each card: what its holder thinks (m = rainbow, "or trash" = could also be dead) · stacks: red, yellow, green, blue, purple, rainbow · slot 1 is newest</div></div>
<script>
const S=${JSON.stringify(steps)};
const F=${focus};
const C=[['#FCEBEB','#A32D2D','#791F1F'],['#FAEEDA','#BA7517','#633806'],['#EAF3DE','#3B6D11','#27500A'],['#E6F1FB','#185FA5','#0C447C'],['#EEEDFE','#534AB7','#3C3489'],['#F1EFE8','#5F5E5A','#2C2C2A']];
const N=['red','yellow','green','blue','purple','rainbow'];
const strip='<div style="display:flex;height:3px;margin:2px 6px 0;border-radius:2px;overflow:hidden"><i style="flex:1;background:#E24B4A"></i><i style="flex:1;background:#EF9F27"></i><i style="flex:1;background:#639922"></i><i style="flex:1;background:#378ADD"></i><i style="flex:1;background:#7F77DD"></i></div>';
let cur=0;const tb=document.getElementById('tb');
S.forEach((s,i)=>{const b=document.createElement('button');b.className='sq-t';b.textContent=s.t;b.onclick=()=>show(i);tb.appendChild(b);});
function show(i){cur=Math.max(0,Math.min(S.length-1,i));const s=S[cur];
 [...tb.children].forEach((b,j)=>b.classList.toggle('on',j===cur));
 document.getElementById('cap').innerHTML='<div style="font-weight:500;font-size:15px;margin-bottom:2px">Turn '+s.t+' · P'+s.p+' to move <span style="font-weight:400;font-size:12px;color:var(--text-secondary)">· clues '+s.c+' · strikes '+s.x+' · deck '+s.d+'</span></div>'+(s.mv?'<div>'+s.mv+'</div>':'')+(s.ex?'<div style="margin-top:4px;color:var(--text-accent)">'+s.ex+'</div>':'');
 let h='<div class="st">'+s.st.map((v,j)=>'<div style="background:'+C[j][0]+';border:0.5px solid '+C[j][1]+';color:'+C[j][2]+'">'+v+'</div>').join('')+'</div>';
 s.h.forEach((hand,p)=>{h+='<div class="rw"><div style="font-size:13px;font-weight:500;color:'+(p===s.p?'var(--text-accent)':'var(--text-secondary)')+'">P'+p+'</div>';
  hand.forEach(([su,r,f,lab,o])=>{const [bg,bd,tx]=C[su];h+='<div class="cd'+(s.hl.includes(o)?' hl':'')+(o===F?' fo':'')+'" style="background:'+bg+';border:'+(f&1?'2px':'0.5px')+' solid '+bd+';color:'+tx+(f&2?';outline:1.5px dashed var(--text-danger);outline-offset:2px':'')+'"><b>'+r+'</b><s>'+N[su]+'</s>'+(su===5?strip:'')+'<u style="border-color:'+bd+'">'+lab+'</u></div>';});h+='</div>';});
 document.getElementById('bd').innerHTML=h;}
document.getElementById('pv').onclick=()=>show(cur-1);document.getElementById('nx').onclick=()=>show(cur+1);show(0);
</script>`;
const out = arg('out') ?? 'sequence.html';
writeFileSync(out, html);
console.log(`${out}: ${steps.length} turns, ${html.length} bytes`);
