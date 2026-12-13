// WaterRest: Hanabi puzzles, lessons, a daily set, games against convention bots, and progress.
import * as H from './engine/index.js';
import { connect, localBackend } from './storage.js';

{
// ------------------------------------------------------------------ constants
const ANIMAL = {red:'crab',yellow:'duck',green:'turtle',blue:'whale',purple:'octopus',rainbow:'jellyfish'};
const HEX = {red:'#e5484d',yellow:'#f2c14b',green:'#3fb36b',blue:'#3b82f6',purple:'#a463e0',rainbow:'#d9c8ff'};
const TINT = {red:'#ffe1df',yellow:'#fff1c9',green:'#d9f4e2',blue:'#dbe8ff',purple:'#eee0fb',rainbow:'linear-gradient(135deg,#ffd6d6,#fff1c4,#d7f5df,#d9e6ff,#ecdcff)'};
const INK = {red:'#a7262b',yellow:'#9a6a00',green:'#22713f',blue:'#1d4fb8',purple:'#6a2fa8',rainbow:'#6b4fb3'};
const SPOTS = {1:[[25,36]],2:[[19,25],[31,47]],3:[[17,21],[25,36],[33,51]],4:[[17,24],[33,24],[17,48],[33,48]],5:[[17,21],[33,21],[25,36],[17,51],[33,51]]};
const SIZE = {1:31,2:22,3:18,4:18,5:16};
const CAT = {'play':'Known play','play-clue':'Play clue','save':'Save','bridge':'Bridge or bluff','bluff-clue':'Bluff','discard-chop':'Discard','discard-trash':'Discard trash','bomb':'Bomb trash','stall':'Stall','trash-clue':'Trash clue','gentleman':"Gentleman's discard",'positional':'Positional discard','sarcastic':'Sarcastic discard','scream':'Scream discard'};
const STAT_CATS = ['play','discard-chop','discard-trash','play-clue','save','bridge','bluff-clue'];
const VERDICT = {correct:'Correct',good:'Playable, not best',weak:'Weak',mistake:'Mistake'};

const isRainbowGame = p => p.setup.config.suits.includes('rainbow');
const RAINBOW_BG = 'linear-gradient(135deg,#ff8a8a,#ffd36b,#6fd69a,#7aa8ff,#c38bff)';
const clueBg = suit => suit === 'rainbow' ? RAINBOW_BG : HEX[suit];
// The whole convention in six rules. Move explanations cite these numbers.
const RULES = [
  ['Every clue means play, unless it’s a save',
   'A save is a number clue, or a rainbow clue on a rainbow card, that touches the chop and lands on a last copy. Everything else is a play clue.'],
  ['The focus is the card most likely to be playable',
   'Among the cards a clue newly touches. Cards teammates have passed over for a while are less likely, so it’s usually the newest. Ties go to the newest. A clue that could be a save on the chop focuses the chop.'],
  ['Read the simplest explanation',
   'In order: it’s playable now; it waits on cards you already hold clued; it waits on cards from other players’ clued cards or newest card; it’s a bluff; and last, nobody else can start it, so your own newest card does.'],
  ['A blind play is a message',
   'If it plays but doesn’t connect, it was a bluff: the clued card is one away, or trash if it can’t be anything useful (a trash bluff). If the player who should bridge takes a turn without bridging, the clued card was a direct play.'],
  ['Only give clues with one reading',
   'Picture the receiver and everyone between you: each must reach the same simplest explanation from what they can see.'],
  ['Get the most from every clue and turn',
   'More plays per clue, protect last copies and useful chop cards, keep the next player busy so they don’t discard, and leave a clue to whoever is better placed to give it.'],
];

const LESSONS = [
  {id:'chop', icon:'green', title:'Your chop', blurb:'Discard the oldest unclued card.',
   rule:['Your chop is your oldest card that has no clue on it. When you discard, it’s always the chop.','You can’t discard while all 8 clue tokens are available, so a full clue bank means someone has to clue.','Discarding gives a clue token back, which is often the right move when nothing better is waiting.'],
   pick:p=>p.category==='discard-chop'},
  {id:'trash', icon:'purple', title:'Known trash', blurb:'Throw away cards that can never be played.',
   rule:['A card is trash once its spot has already been played, or a card it needs is gone for good.','When clues tell you a card is trash, discard it ahead of your chop: it costs nothing.'],
   pick:p=>p.category==='discard-trash'},
  {id:'play', icon:'yellow', title:'Playing what you know', blurb:'Play cards the clues prove are playable.',
   rule:['If every card your clues allow would be playable right now, play it.','With several known plays, play the newest first.','The opening is different, until anyone discards: every 1 a 1 clue touches is playable, and with several 1s you play the one nearest your chop first, since it’s the one you’d lose next.','Once cards start cycling, a 1 clue is like any other clue: only its focus is promised playable.'],
   pick:p=>p.category==='play'},
  {id:'playclue', icon:'blue', title:'Play clues and focus', blurb:'Every clue says “play this” unless it’s a save.',
   rule:['Colour clues and number clues are both play clues by default.','When a clue touches several new cards, the focus is the one most likely to be playable. That’s usually the newest card; ties go to the newest.','A number clue that touches the chop focuses the chop only when it could be a save.','Only the focus is promised playable; the other touched cards just learn something.'],
   pick:p=>p.category==='play-clue'},
  {id:'save', icon:'red', title:'Saves', blurb:'Protect a unique card on someone’s chop.',
   rule:['A number clue that touches the chop and lands on a unique card means “don’t discard this”.','A rainbow clue on a rainbow card on the chop is a save too: every rainbow card is unique.','On a card that isn’t unique, the same clue is just a play clue.','Saved cards wait until they’re known to be playable.'],
   pick:p=>p.category==='save'},
  {id:'bridge', icon:'green', title:'Bridges and waiting', blurb:'Fill the gap under a clued card.',
   rule:['If a play clue lands on a card that isn’t playable yet, the missing cards are in other hands.','Whoever holds the next missing card plays it: from a clued card, or blind from the slot that was their newest when the clue was given.','Each missing card comes from a different player. Nobody blind-plays twice for one clue; if your newest card is already promised to another bridge, the next one comes from your next newest.','If nobody else can start it, the clued player blind-plays their own newest card.','Reverse: if the clued player sees the bridge card in someone’s newest slot, they wait. If that player has their turn and doesn’t bridge, the clued card was a direct play.'],
   pick:p=>p.category==='bridge' && p.verified.startsWith('bridged')},
  {id:'bluff', icon:'purple', title:'Bluffs', blurb:'A blind play that doesn’t connect.',
   rule:['Only the player right after the clue giver can be bluffed.','From their seat a bluff looks like a bridge, so they blind-play their newest card.','If it plays but doesn’t connect, the clued card is one away from playable. Hold it.','A trash bluff clues a card that can only be trash, like a 1 that’s already played: after the blind play, the receiver knows to throw it away.','Nobody else tries to bridge it afterwards.'],
   pick:p=>p.category==='bluff-clue' || (p.category==='bridge' && p.verified.startsWith('bluffed'))},
  {id:'rainbow', icon:'rainbow', title:'Rainbow games', blurb:'A sixth colour where every card is unique.',
   rule:['Rainbow (the jellyfish) is a sixth colour with its own clue. Red, yellow and the rest don’t touch it.','It has one copy of each number, so every rainbow card is unique: lose one and that stack stops there.','A rainbow clue on a rainbow card on the chop is a save, just like a number clue on a unique card.','Rainbow 5s and every other rainbow card on the chop need saving before anything else.'],
   pick:p=>isRainbowGame(p) && ['save','play-clue','play'].includes(p.category)},
];

// The table's conventions, one entry each: the glossary on the Learn tab, and the tags puzzles
// are drilled by. `test` picks the puzzles whose answer uses the convention (none: guide only).
const bestReasons = P => P.answers.map(a => P.ranking.find(m => H.actionKey(m.action) === H.actionKey(a))?.reason || '').join(' ');
const GUIDE = [
  {id:'chop', name:'Chop and discards', text:['Your chop is your oldest card with no clue on it. When you discard, it’s the chop.','Known trash goes first: a card whose spot is already played, or that can never be reached.','A trash clue marks a trash card so its holder discards it instead of a key card on their chop, and gets the clue back.'],
    test:P => ['discard-chop','discard-trash','trash-clue'].includes(P.category)},
  {id:'focus', name:'Play clues and focus', text:['Every clue means “play”, unless it’s a save.','The focus is the newly touched card most likely to be playable: usually the newest. Only the focus is promised playable.','A clue that pins a card already clued, like a colour that shows your 2 is the red 2, is a fill-in: play what it now proves.'],
    test:P => P.category === 'play-clue' && !/bridge|must/.test(bestReasons(P))},
  {id:'save', name:'Saves', text:['A number clue on the chop that lands on a last copy says “keep this”. A rainbow clue on a rainbow card on the chop is a save too, since every rainbow card is unique.','Save, not play: a colour clue on the next player’s chop, when they have no known play and would discard next, is a save even if the card could be playable.','5s on the chop get saved before they’re lost; a 5 clue off the chop at full clues is a stall.'],
    test:P => P.category === 'save'},
  {id:'bridge', name:'Bridges', text:['A play clue on a card that isn’t playable yet asks the table to fill the gap.','The missing cards come from other players’ clued cards, or blind from the card that was their newest when the clue was given.','If the player who should bridge takes a turn without doing it, the clued card was a direct play (the reverse).'],
    test:P => (P.category === 'bridge' && !/bluff|gentleman|promised|Reverse/i.test(bestReasons(P))) || (P.category === 'play-clue' && /bridge|must/.test(bestReasons(P)))},
  {id:'layered', name:'Layered bridge', text:['One player can hold several missing cards: their newest unclued cards, newest first, in order.','After the first blind play, their next layer is the newest card they held when the clue was given, not a card they drew since.','A later clue on the same suit keeps using that player’s next layer.'],
    test:P => /promised|next layer/.test(bestReasons(P))},
  {id:'chain', name:'Chain bridge', text:['A bridge can mix sources: the next player’s newest card (a blind play), cards already clued in their hand, and the receiver’s own clued cards of that suit.','A colour clue’s other touched card can fill the gap under its focus, once the next player’s blind play starts the chain. When the focus is later pinned down, the other card is the missing one.']},
  {id:'bluff', name:'Bluffs', text:['Only the player right after the clue giver can be bluffed. From their seat it looks like a bridge, so they blind-play their newest card.','If it plays but doesn’t connect, the clued card is one away from playable: hold it.','A trash bluff clues a card that can only be trash; after the blind play, the receiver throws it away.'],
    test:P => P.category === 'bluff-clue' || (P.category === 'bridge' && /bluff/.test(bestReasons(P)) && !/Reverse/.test(bestReasons(P)))},
  {id:'reverse', name:'Reverse bluff', text:['A clue that touches only a trash card, when the only way it could have been useful is as one specific playable card, tells whoever holds that card unseen that it’s their newest card.','The clue giver could only know to give it by seeing that card, so the holder blind-plays it.'],
    test:P => /Reverse bluff/.test(bestReasons(P))},
  {id:'gentleman', name:'Gentleman’s discard', text:['Discarding a card you know is playable, while a teammate holds the other copy as their newest card, tells them to blind-play theirs.','You get a clue back and the play still happens.'],
    test:P => P.category === 'gentleman' || /Gentleman/i.test(bestReasons(P))},
  {id:'delay', name:'Delay message', text:['If a teammate held the card just below one reading of your clued card, knew it was playable, and took a turn without playing it, that reading is wrong.','When a clue promised exactly one card and the delay rules out its focus, the promise moves to the other card the same clue touched.'],
    test:P => /delay/i.test(bestReasons(P))},
  {id:'duplicate', name:'Sarcastic discard', text:['Discarding a clued card that’s still needed (not playable, not trash) says you see its other copy.','If you see no other copy anywhere, it’s your own newest unclued card from that moment: keep it.'],
    test:P => P.category === 'sarcastic' || /Sarcastic discard/.test(bestReasons(P))},
  {id:'scream', name:'Scream discard', text:['With no clues left, discarding a card that isn’t your chop tells the next player their chop is worth keeping.','They treat it as saved and discard their next oldest card instead. Near the end of the deck the same discard is positional instead.'],
    test:P => P.category === 'scream' || /scream discard/i.test(bestReasons(P))},
  {id:'fix', name:'Let it bomb', text:['When a teammate is about to misplay a trash card, a strike can cost less than the clue it takes to fix it.','With all clue tokens in the bank you can’t discard, so bombing known trash clears it.'],
    test:P => P.category === 'bomb'},
  {id:'positional', name:'Positional discard', text:['Near the end of the deck, discarding a card that isn’t your chop (or the known trash you’d throw first) points at the same slot in a teammate’s hand: the one card there that will play, now or once the clued cards before it are played, gets played.','The signal follows the card: if it shifts slots after its holder draws, it still plays. If you can see that card in someone else’s hand, it isn’t yours.'],
    test:P => P.category === 'positional' || /Positional discard/.test(bestReasons(P))},
  {id:'endgame', name:'Endgame odds', text:['Once the deck is down to about one card per player and a strike is still safe, a blind play that’s at least an even chance beats a discard: there’s no time left to clue it.','Count the unseen cards yourself, leaving out ones your clues already pin down.'],
    test:P => /deck is almost gone/.test(bestReasons(P))},
];
const tagsOf = P => GUIDE.filter(g => g.test && g.test(P));
const guideById = id => GUIDE.find(g => g.id === id);

// ------------------------------------------------------------------ helpers
// Small chips naming the rules a move rests on; tapping one opens the rules sheet.
const ruleChips = m => m && m.rules && m.rules.length ? `<span class="rulechips">${m.rules.map(n => `<a href="#learn" class="rulechip" title="${esc(RULES[n - 1][0])}">Rule ${n}</a>`).join('')}</span>` : '';
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $ = id => document.getElementById(id);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const seeded = seed => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const hashStr = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 2147483647, 7) || 1;
const icon = suit => `<svg viewBox="0 0 40 40" aria-hidden="true"><use href="#a-${suit}-0"/></svg>`;

function animals(suit, rank, seed = 0){
  const s = SIZE[rank], ink = INK[suit];
  const crowd = SPOTS[rank].map(([x, y], i) => `<use href="#a-${suit}-${(seed + i) % 3}" x="${x - s/2}" y="${y - s/2}" width="${s}" height="${s}"/>`).join('');
  return `<svg viewBox="0 0 50 70" aria-hidden="true" font-family="M PLUS Rounded 1c, system-ui, sans-serif"><text x="5" y="13" font-size="11" font-weight="800" fill="${ink}">${rank}</text><text x="45" y="65" font-size="11" font-weight="800" fill="${ink}" text-anchor="end">${rank}</text>${crowd}</svg>`;
}

// ------------------------------------------------------------------ progress, ratings and storage
const emptyRating = () => ({r: H.START_RATING, n: 0, hist: []});
const emptyProgress = () => ({done:{}, stats:{}, daily:null, streak:{last:null, count:0, best:0}, rating: emptyRating(),
  badges:{}, feats:{}, games:{played:0, best:0, perfect:0, rainbowPerfect:0}, run:{cur:0, best:0}, review:{}, updated:0});
let prog = emptyProgress();
try { prog = {...emptyProgress(), ...JSON.parse(localStorage.getItem('waterrest-progress') || 'null')}; } catch {}
prog = {...emptyProgress(), ...prog}; prog.rating ||= emptyRating();
let backend = localBackend();
let writeTimer = null;
/** Puzzle ratings learned from everyone's answers (shared back ends only). */
const puzzleRatings = new Map();
let board = null; // leaderboard rows, loaded on the Progress tab

function mergeProgress(a, b){
  const rank = v => ({correct:3, good:2, weak:1, mistake:0}[v] ?? -1);
  const done = {...a.done};
  for (const [k, v] of Object.entries(b.done || {})) if (rank(v) > rank(done[k])) done[k] = v;
  const stats = {...a.stats};
  for (const [k, v] of Object.entries(b.stats || {})) if (!stats[k] || v.t > stats[k].t) stats[k] = v;
  const newer = (b.updated || 0) > (a.updated || 0) ? b : a;
  // The rating with more rated attempts behind it wins.
  const ra = a.rating || emptyRating(), rb = b.rating || emptyRating();
  // Badges keep the earliest date; feats, games and best runs keep the best of both.
  const badges = {...(b.badges || {})};
  for (const [k, v] of Object.entries(a.badges || {})) badges[k] = Math.min(v, badges[k] ?? Infinity);
  const ga = a.games || {}, gb = b.games || {};
  const games = Object.fromEntries(['played', 'best', 'perfect', 'rainbowPerfect'].map(k => [k, Math.max(ga[k] || 0, gb[k] || 0)]));
  const streak = {...(newer.streak || a.streak), best: Math.max(a.streak?.best || 0, b.streak?.best || 0, newer.streak?.count || 0)};
  return {done, stats, daily: newer.daily, streak, rating: rb.n > ra.n ? rb : ra, badges, feats: {...a.feats, ...b.feats}, games,
    run: {cur: newer.run?.cur || 0, best: Math.max(a.run?.best || 0, b.run?.best || 0)}, review: newer.review || a.review || {}, updated: Math.max(a.updated || 0, b.updated || 0)};
}
function saveProgress(){
  prog.updated = Date.now();
  try { localStorage.setItem('waterrest-progress', JSON.stringify(prog)); } catch {}
  clearTimeout(writeTimer);
  writeTimer = setTimeout(() => backend.saveProgress(prog).catch(() => {}), 1200);
}
// ------------------------------------------------------------------ puzzle notes
// Your own notes on puzzles, kept in this browser, and the last move you chose on each, so a set
// of them can be exported in one go (to send as feedback).
const NOTES_KEY = 'waterrest-notes', TRIES_KEY = 'waterrest-attempts';
const loadJSON = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch { return {}; } };
let notes = loadJSON(NOTES_KEY), tries = loadJSON(TRIES_KEY);
const noteOf = id => notes[id]?.text?.trim() ? notes[id] : null;
const noteCount = () => Object.values(notes).filter(n => n.text?.trim()).length;
function setNote(P, text){
  if (text.trim()) notes[P.id] = {text, code: P.code, at: Date.now()};
  else delete notes[P.id];
  try { localStorage.setItem(NOTES_KEY, JSON.stringify(notes)); } catch {}
}
function recordTry(P, S, action, verdict){
  const card = action.type === 'clue' ? '' : ` (the ${H.cardName(S.cards[action.cardOrder])})`;
  tries[P.id] = {move: plainHz(P.viewer)(H.describeAction(S, action)) + card, verdict, at: Date.now()};
  try { localStorage.setItem(TRIES_KEY, JSON.stringify(tries)); } catch {}
}
/** Like humanizer, for plain text (exports): "player 2" -> P2, and "you" for the solver. */
const plainHz = viewer => t => String(t).replace(/\bplayer (\d)\b/g, (_, d) => +d === viewer ? 'you' : `P${d}`);
/** Every noted puzzle, with its answer and your last move, ready to export. */
function notesEntries(){
  return Object.entries(notes).filter(([, n]) => n.text?.trim()).sort((a, b) => a[1].at - b[1].at).map(([id, n]) => {
    const P = all.find(p => p.id === id) || minePuzzles().find(p => p.id === id);
    const t = tries[id];
    let answer = null, S = null;
    try { if (P) { S = H.loadPuzzle(P); answer = P.answers.map(a => plainHz(P.viewer)(H.describeAction(S, a))).join(' / '); } } catch {}
    return {code: P?.code || n.code, id, players: P?.setup.numPlayers ?? null, category: P ? CAT[P.category] : null, difficulty: P?.difficulty ?? null,
      fromTable: P ? /^From a table game/.test(P.verified || '') : null, answer, myMove: t?.move ?? null,
      result: t ? (t.verdict === 'correct' ? 'right' : t.verdict) : 'not answered', note: n.text.trim(), updated: new Date(n.at).toISOString()};
  });
}
function notesMarkdown(){
  const list = notesEntries();
  return [`# WaterRest puzzle notes (${list.length}), exported ${today()}`, '',
    ...list.flatMap(e => [`## ${e.code} · ${e.id}`,
      `- ${[e.players && `${e.players} players`, e.category, e.difficulty && `difficulty ${e.difficulty}/5`, e.fromTable === null ? null : e.fromTable ? 'from a table game' : 'from bot self-play'].filter(Boolean).join(' · ')}`,
      e.answer ? `- Answer: ${e.answer}` : null,
      `- My move: ${e.myMove ? `${e.myMove} (${e.result})` : 'not answered'}`,
      // One line per noted move, so each comment stays tied to its turn.
      ...(e.note.includes('\n') ? ['- Notes:', ...e.note.split(/\n+/).filter(l => l.trim()).map(l => `  - ${l.trim()}`)] : [`- Note: ${e.note}`]), ''].filter(x => x !== null))].join('\n');
}
function download(name, text, type){
  const url = URL.createObjectURL(new Blob([text], {type}));
  const a = Object.assign(document.createElement('a'), {href: url, download: name});
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** The notes box on a puzzle: saved as you type. */
function notesBoxHTML(P){
  const n = noteOf(P.id), count = noteCount();
  return `<details class="notes" ${n ? 'open' : ''}><summary>My notes${n ? ' ✎' : ''}</summary>
    <textarea id="noteText" rows="3" placeholder="Your thoughts on this puzzle: was the answer right, was it unclear, what did the history show?">${esc(n?.text ?? '')}</textarea>
    <div id="noteJumps">${jumpsHTML(n?.text ?? '')}</div>
    <p class="muted small"><span id="noteSaved">${n ? 'Saved in this browser.' : 'Saved in this browser as you type.'}</span></p>
    <a href="#progress" class="nexport" data-notes>Export all notes (<span id="noteCount">${count}</span>) →</a></details>`;
}
let scrollToNotes = false;
function wireNotes(P){
  document.querySelectorAll('[data-notes]').forEach(a => a.onclick = () => { scrollToNotes = true; });
  const t = $('noteText'); if (!t) return;
  let timer = null;
  t.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { setNote(P, t.value); $('noteSaved').textContent = t.value.trim() ? 'Saved.' : 'Note removed.'; $('noteCount').textContent = noteCount(); const sh = $('sheetText'); if (sh) sh.value = t.value; refreshJumps($('noteJumps'), t.value); }, 300); };
  wireJumps(document.querySelector('details.notes') || document);
  t.onblur = () => { clearTimeout(timer); setNote(P, t.value); };
}

// The note panel: a small floating sheet you can keep open while stepping through the history, to
// note a move as you see it. It edits the same note as the box under the puzzle.
const NOTE_TAGS = ['Answer looks wrong', 'Another move is as good', 'Unclear or ambiguous', 'Too easy', 'Good puzzle', 'Reason text is off'];
let sheetOn = false;
/** The move the timeline shows now, as plain text for a note: "Move 23 (P2 clues red to P0)". */
function noteMoveRef(){
  const T = ps?.tl;
  if (!T || T.kind !== 'puzzle') return 'Puzzle position';
  if (T.k === T.start && !ps.result) return 'Puzzle position';
  if (T.k === 0) return 'The deal';
  return `Move ${T.k} (${plainHz(T.viewer)(T.lines[T.k - 1])})`;
}
function openNoteSheet(addMove){
  if (!ps) return;
  sheetOn = true; updateNoteSheet();
  if (addMove) noteAppend(`${noteMoveRef()}: `);
  else { const t = $('sheetText'); t?.focus(); t?.setSelectionRange(t.value.length, t.value.length); }
}
function closeNoteSheet(){ sheetOn = false; $('notesheet')?.remove(); }
/** Adds text on a line of its own at the end of the note, saves, and puts the cursor after it. */
function noteAppend(text){
  const t = $('sheetText'); if (!t || !ps) return;
  $('notesheet')?.classList.remove('folded');
  const v = t.value.replace(/\s+$/, '');
  t.value = (v ? v + '\n' : '') + text;
  saveSheet(); t.focus(); t.setSelectionRange(t.value.length, t.value.length);
}
function saveSheet(){
  const t = $('sheetText'); if (!t || !ps) return;
  setNote(ps.P, t.value);
  const box = $('noteText'); if (box && box !== t) box.value = t.value;
  refreshJumps($('noteJumps'), t.value);
  const st = $('sheetSaved'); if (st) st.textContent = t.value.trim() ? 'Saved' : 'Empty';
  const nc = $('noteCount'); if (nc) nc.textContent = noteCount();
  const sc = $('sheetCount'); if (sc) sc.textContent = noteCount();
  refreshJumps($('sheetJumps'), t.value);
  document.querySelectorAll('[data-note]').forEach(b => b.classList.toggle('noted', !!noteOf(ps.P.id)));
}
/** Draws or refreshes the panel (after any redraw or move step) so it follows the timeline. */
function updateNoteSheet(){
  let el = $('notesheet');
  if (!sheetOn || !ps || !(mode === 'puzzles' || ps.ctx.kind === mode)) { el?.remove(); if (!ps) sheetOn = false; return; }
  const ref = noteMoveRef();
  if (el && el.dataset.pid === ps.P.id) { const b = $('sheetMove'); if (b) b.innerHTML = `＋ ${esc(ref)}`; return; }
  el?.remove();
  el = document.createElement('section');
  el.id = 'notesheet'; el.dataset.pid = ps.P.id; el.setAttribute('aria-label', 'Note on this puzzle');
  el.innerHTML = `<div class="shead"><b>✎ ${esc(ps.P.code)}</b><span class="muted small" id="sheetSaved">${noteOf(ps.P.id) ? 'Saved' : 'Saved as you type'}</span>
      <button class="ib sm" id="sheetFold" aria-label="Fold the note" aria-expanded="true">▴</button><button class="ib sm" id="sheetClose" aria-label="Close the note">×</button></div>
    <button class="nchip mv" id="sheetMove" title="Add the move on screen to the note">＋ ${esc(ref)}</button>
    <div class="tags">${NOTE_TAGS.map(t => `<button class="nchip" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}</div>
    <textarea id="sheetText" rows="3" placeholder="Step through the history and tap ＋ to note the move you're on.">${esc(noteOf(ps.P.id)?.text ?? '')}</textarea>
    <div id="sheetJumps">${jumpsHTML(noteOf(ps.P.id)?.text ?? '')}</div>
    <a href="#progress" class="nexport foot" data-notes>Export all notes (<span id="sheetCount">${noteCount()}</span>) →</a>`;
  document.body.append(el);
  const t = $('sheetText'); let timer = null;
  // Folded, it's one line: the ＋ button stays, so you can step through moves with the board in view.
  const fold = (on) => { el.classList.toggle('folded', on); $('sheetFold').textContent = on ? '▾' : '▴'; $('sheetFold').setAttribute('aria-expanded', String(!on)); };
  $('sheetFold').onclick = () => fold(!el.classList.contains('folded'));
  t.oninput = () => { clearTimeout(timer); timer = setTimeout(saveSheet, 250); };
  t.onblur = () => { clearTimeout(timer); saveSheet(); if (innerWidth < 900) setTimeout(() => { if (!el.contains(document.activeElement)) fold(true); }, 150); };
  t.onfocus = () => fold(false);
  $('sheetClose').onclick = closeNoteSheet;
  $('sheetMove').onclick = () => noteAppend(`${noteMoveRef()}: `);
  el.querySelectorAll('[data-tag]').forEach(b => b.onclick = () => noteAppend(`${b.dataset.tag}. `));
  el.querySelectorAll('[data-notes]').forEach(a => a.onclick = () => { scrollToNotes = true; closeNoteSheet(); });
  wireJumps(el);
}
/** The moves a note mentions ("Move 17 (...)"), in order, each once. */
const noteMoves = text => [...new Set([...String(text).matchAll(/\bMove (\d+)\b/g)].map(m => +m[1]))].sort((a, b) => a - b);
/** Jump buttons for the moves a note mentions: each opens the history at that move. */
const jumpsHTML = text => { const ms = noteMoves(text); return ms.length ? `<div class="jumps" data-ms="${ms.join(',')}"><span class="muted small">Jump to:</span>${ms.map(k => `<button class="nchip" data-jump="${k}">Move ${k}</button>`).join('')}</div>` : ''; };
function jumpToMove(k){
  if (!ps) return;
  ps.tl ||= puzzleTL();
  const N = ps.tl.states.length - 1;
  if (k > N) toast(`Move ${k} comes after the puzzle position: answer first to see it.`);
  timelineControl('seek', Math.min(k, N));
}
/** Redraws a jump row only when the moves changed: redrawing under a tap (the text box losing focus
 *  as you tap a jump) would swallow the tap. */
function refreshJumps(el, text){
  if (!el) return;
  const ms = noteMoves(text).join(',');
  if ((el.querySelector('.jumps')?.dataset.ms ?? '') === ms) return;
  el.innerHTML = jumpsHTML(text); wireJumps(el);
}
function wireJumps(root){ root.querySelectorAll('[data-jump]').forEach(b => b.onclick = () => jumpToMove(+b.dataset.jump)); }
/** A note's text for display, with each "Move N" a link to that move of that puzzle. */
const noteLinked = (code, text) => esc(text).replace(/\bMove (\d+)\b/g, (m, k) => `<a class="link" href="#${esc(code)}@${k}">${m}</a>`);
const noteBtn = (label) => `<button class="ib${ps && noteOf(ps.P.id) ? ' noted' : ''}" data-note aria-label="${label}" title="${label}">✎</button>`;
function wireNoteBtns(root){ root.querySelectorAll('[data-note]').forEach(b => b.onclick = () => openNoteSheet(!!activeTL() && !atPuzzle())); }

const solvedCount = () => Object.values(prog.done).filter(v => v === 'correct').length;
const ratingOf = P => puzzleRatings.get(P.id) ?? {r: H.baseRating(P.difficulty), n: 0};

async function connectBackend(){
  try {
    backend = await connect();
    const saved = await backend.loadProgress().catch(() => null);
    if (saved) prog = mergeProgress(prog, saved);
    prog = {...emptyProgress(), ...prog}; prog.rating ||= emptyRating();
    checkBadges(true);
    const pr = await backend.puzzleRatings().catch(() => new Map());
    pr.forEach((v, k) => puzzleRatings.set(k, v));
    saveProgress();
    render();
  } catch { /* stays on this device */ }
}

/** Records an answer. The first attempt at each puzzle is rated; returns the rating change, if any. */
function record(P, verdict){
  const first = prog.done[P.id] === undefined;
  let rated = null;
  if (first && !P.retired) {
    const s = prog.stats[P.category] ||= {t:0, c:0};
    s.t++; if (verdict === 'correct') s.c++;
    const before = prog.rating.r;
    const puzzle = ratingOf(P);
    const res = H.rateAttempt({r: prog.rating.r, n: prog.rating.n}, puzzle, verdict);
    prog.rating = {r: res.solver.r, n: res.solver.n, hist: [...(prog.rating.hist || []), [Date.now(), res.solver.r]].slice(-300)};
    puzzleRatings.set(P.id, res.puzzle);
    rated = {before, after: res.solver.r, delta: res.solver.r - before, puzzle: puzzle.r};
    prog.run.cur = verdict === 'correct' ? prog.run.cur + 1 : 0;
    prog.run.best = Math.max(prog.run.best, prog.run.cur);
    if (verdict === 'correct' && puzzle.r - before >= 300) prog.feats.bigFish = true;
    backend.recordPuzzle(P.id, res.puzzleDelta, H.baseRating(P.difficulty)).catch(() => {});
  }
  if (prog.done[P.id] !== 'correct') prog.done[P.id] = verdict;
  scheduleReview(P, verdict);
  checkBadges();
  saveProgress();
  if (first) backend.savePlayer({rating: prog.rating.r, n: prog.rating.n, solved: solvedCount(), badges: Object.keys(prog.badges).length}).catch(() => {});
  return rated;
}
// Spaced review: a missed puzzle comes back a day later, then after 3 and 7 more days once it's
// solved each time it's due. Three solves in a row and it's learned.
const DAY = 864e5, GAPS = [1, 3, 7];
function scheduleReview(P, verdict){
  const r = prog.review ||= {}, cur = r[P.id], now = Date.now();
  if (verdict !== 'correct') { r[P.id] = {due: now + GAPS[0] * DAY, box: 0}; return; }
  if (!cur || cur.due > now) return; // solved early: keep the schedule
  if (cur.box + 1 >= GAPS.length) delete r[P.id];
  else r[P.id] = {due: now + GAPS[cur.box + 1] * DAY, box: cur.box + 1};
}
// Your own puzzles: positions from games against the bots where the coach disagreed with you.
// Kept on this device, graded by today's rules, never rated.
const loadMine = () => { try { return JSON.parse(localStorage.getItem('waterrest-mine') || '[]'); } catch { return []; } };
let mineCache = null;
function minePuzzles(){
  if (mineCache) return mineCache;
  mineCache = loadMine().map(m => {
    try {
      const S = H.replay(m.setup, m.actions), ranking = H.recommend(S), top = ranking[0].score;
      return {id: m.id, setup: m.setup, actions: m.actions, viewer: S.currentPlayer, category: ranking[0].kind, difficulty: 3,
        answers: ranking.filter(x => x.score >= top - 1e-9).map(x => x.action), ranking, log: [],
        verified: 'From your own game against the bots. The coach preferred this move', future: [],
        source: {seed: m.setup.seed ?? 0, turn: m.actions.length + 1}, code: m.code, retired: true, mine: true};
    } catch { return null; }
  }).filter(Boolean);
  mineCache.forEach(p => byCode.set(p.code, p));
  return mineCache;
}
function saveMine(S){
  const list = loadMine(), actions = S.history.map(toAction);
  const id = `mine-${Date.now()}`, code = 'MY-' + puzzleCode(id).slice(3, 7);
  list.push({id, code, setup: {numPlayers: S.config.numPlayers, seed: game.setup.seed, config: S.config}, actions, created: Date.now()});
  try { localStorage.setItem('waterrest-mine', JSON.stringify(list.slice(-100))); } catch {}
  mineCache = null;
  return code;
}
const dueForReview = () => [...all, ...minePuzzles()].filter(p => prog.review?.[p.id] && prog.review[p.id].due <= Date.now());
const accuracy = cat => { const s = prog.stats[cat]; return s && s.t >= 3 ? s.c / s.t : 0.5; };

// ------------------------------------------------------------------ reports
async function sendReport(P, chosen, note){
  const item = {code: P.code, puzzle: P.id, move: chosen ? H.actionKey(chosen.action) : null, verdict: chosen ? chosen.kind : null, note: note.slice(0, 1000), at: new Date().toString()};
  const saved = await backend.sendReport(item).catch(() => 'device');
  let all = [];
  try { all = JSON.parse(localStorage.getItem('waterrest-reports') || '[]'); } catch {}
  return {saved, all};
}

// ------------------------------------------------------------------ text
function humanizer(viewer){
  return t => esc(t)
    .replace(/\bplayer (\d)\b/g, (_, d) => +d === viewer ? 'you' : `P${d}`)
    .replace(/\bP(\d)\b/g, (m, d) => +d === viewer ? `${m} (you)` : m);
}
function moveText(before, h){
  const who = `P${h.player}`;
  if (h.type === 'clue') {
    const slots = before.hands[h.target].map((o, i) => h.touched.includes(o) ? i + 1 : 0).filter(Boolean);
    return `${who} clues ${H.clueName(h.clue)} to P${h.target} (slot${slots.length > 1 ? 's' : ''} ${slots.join(', ')})`;
  }
  const what = `${H.cardName(h.card)} from slot ${h.slot + 1}`;
  if (h.type === 'discard') return `${who} discards ${what}`;
  // A play from a card with no clue on it is a blind play (a bridge or a bluff).
  const blind = !before.knowledge[h.card.order]?.clued;
  if (blind) return h.success ? `${who} blind-plays ${what}` : `${who} blind-plays ${what} and misses: strike`;
  return h.success ? `${who} plays ${what}` : `${who} misplays ${what}: strike`;
}
function knowText(S, o){
  const k = S.knowledge[o];
  const kinds = k.possibleSuits.length === S.config.suits.length ? 'any colour' : k.possibleSuits.join(' or ');
  const counts = k.possibleRanks.length === 5 ? 'any number' : k.possibleRanks.join(', ');
  return `${k.clued ? 'Clued. ' : 'Not clued. '}Could be ${kinds} · ${counts}.`;
}

// ------------------------------------------------------------------ table
/** The clues that touched a card, in order, each once: shown as small tags on its top edge, so
 *  you can tell a colour clue from a number clue at a glance. */
function clueMarks(S, o){
  if (!S.knowledge[o]?.clued) return '';
  const seen = new Set(), tags = [];
  for (const h of S.history) {
    if (h.type !== 'clue' || !h.touched.includes(o)) continue;
    const key = h.clue.kind === 'suit' ? 's:' + h.clue.suit : 'r:' + h.clue.rank;
    if (seen.has(key)) continue; seen.add(key);
    tags.push(h.clue.kind === 'suit'
      ? `<i class="cm col" style="--c:${h.clue.suit === 'rainbow' ? 'conic-gradient(#e5484d,#f2c14b,#3fb36b,#3b82f6,#a463e0,#e5484d)' : HEX[h.clue.suit]}" title="${esc(h.clue.suit)} clue"></i>`
      : `<i class="cm num" title="${h.clue.rank} clue">${h.clue.rank}</i>`);
  }
  return tags.length ? `<span class="cmarks" aria-hidden="true">${tags.join('')}</span>` : '';
}
function face(S, o, cls){
  const c = S.cards[o], k = S.knowledge[o];
  // Last copy: everything else of it is discarded (public knowledge), so it must not be lost.
  const last = H.isCritical(S, c) && !H.isTrash(S, c);
  return `<span class="card f-${c.suit} ${k.clued ? 'clued' : ''} ${last ? 'last' : ''} ${cls}" data-o="${o}" role="img" aria-label="${esc(H.cardName(c))}${k.clued ? ', clued' : ''}${last ? ', last copy' : ''}">${animals(c.suit, c.rank, o)}${clueMarks(S, o)}${last ? '<i class="lastmark" aria-hidden="true">!</i>' : ''}</span>`;
}
function back(S, o, cls){
  const k = S.knowledge[o];
  const one = k.possibleSuits.length === 1 ? k.possibleSuits[0] : null;
  const rank = k.possibleRanks.length === 1 ? k.possibleRanks[0] : 0;
  const ghost = one ? `<svg class="ghost" viewBox="0 0 40 40" aria-hidden="true"><use href="#a-${one}-0"/></svg>` : '';
  const kn = rank ? `<b class="kn">${rank}</b>` : '';
  const pips = k.possibleSuits.length < S.config.suits.length && !one ? `<span class="pips">${k.possibleSuits.map(s => `<i style="background:${HEX[s]}"></i>`).join('')}</span>` : '';
  const ranks = !rank && k.possibleRanks.length < 5 ? `<span class="ranks">${k.possibleRanks.join(' ')}</span>` : '';
  const label = `${one ?? 'unknown colour'}, ${rank || 'unknown number'}${k.clued ? ', clued' : ''}`;
  return `<span class="card back ${one ? 'k-' + one : ''} ${k.clued ? 'clued' : ''} ${cls}" data-o="${o}" role="img" aria-label="${esc(label)}">${ghost}${kn}${ranks}${pips}${clueMarks(S, o)}</span>`;
}

/** Draws a table from `viewer`'s seat. opts: marks {ans, mine, hit, sel}, reveal (show your own cards), canAct, badge, caption, labels. */
function tableHTML(S, viewer, opts = {}){
  const v = H.getPlayerView(S, viewer), n = v.numPlayers, m = opts.marks || {};
  const has = (set, o) => set && set.has(o);
  const cls = o => [has(m.ans, o) && 'ans', has(m.mine, o) && 'mine', has(m.hit, o) && 'hit', m.sel === o && 'sel'].filter(Boolean).join(' ');
  const tokens = Array.from({length: v.maxClueTokens}, (_, i) => `<i class="${i < v.clueTokens ? 'on' : ''}"></i>`).join('');
  const fuse = Array.from({length: v.maxStrikes}, (_, i) => `<i class="${i < v.strikes ? 'on' : ''}"></i>`).join('');
  const order = Array.from({length: n - 1}, (_, i) => (viewer + 1 + i) % n);
  const lastClue = [...S.history].reverse().find(h => h.type === 'clue');
  const tag = (long, short, cls = '') => `<em class="${cls}"><span class="lg">${long}</span><span class="sh">${short}</span></em>`;
  const turnTag = p => S.status === 'ongoing' && S.currentPlayer === p ? tag('to move', 'turn', 'turn') : '';
  const spot = s => {
    const r = v.stacks[s];
    const pic = r ? `<span class="card f-${s}" role="img" aria-label="${esc(s)} up to ${r}">${animals(s, r, r)}</span>` : `<span class="pool" role="img" aria-label="no ${esc(s)} played yet">${icon(s)}</span>`;
    // Complete: the stack is as high as it can ever get (5, or lower if a card it needs is gone).
    const top = H.maxReachableRank(S, s), done = r === top;
    // A small badge on the card's corner, so it takes no row of its own.
    const note = done ? `<b class="done" title="${top === 5 ? 'Done' : `Done: ${top} is as high as it can go`}" aria-label="${top === 5 ? 'done' : `done at ${top}`}">✓${top === 5 ? '' : top}</b>`
      : top < 5 ? `<b class="cap" title="Can only reach ${top}: a card it needs is gone" aria-label="can only reach ${top}">max ${top}</b>` : '';
    return `<div class="spot ${done ? 'complete' : ''}" data-suit="${esc(s)}"><span class="spic">${pic}${note}</span><span>${esc(s)}</span></div>`;
  };
  const disabled = opts.canAct ? '' : 'disabled';
  const mind = o => { const x = opts.minds?.get(o); return x ? `<span class="mind ${x.wrong ? 'wrong' : ''}" title="${esc(x.label)}" aria-label="${esc(x.label)}${x.wrong ? ', which is wrong' : ''}">${x.html}</span>` : ''; };
  return `
    <div class="status">
      <span>Clues <span class="tokens">${tokens}</span> <b>${v.clueTokens}</b></span>
      <span class="fuse">Strikes${fuse}</span>
      <span>Deck <b>${v.drawPileSize}</b>${v.turnsLeft !== null ? ' · final round' : ''}</span>
      ${opts.badge ? `<span class="badge">${esc(opts.badge)}</span>` : ''}
      <button class="histbtn trashbtn" data-trash aria-label="Discard pile (${S.discardPile.length})"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>${S.discardPile.length ? `<span class="count">${S.discardPile.length}</span>` : ''}</button>
      <button class="histbtn" data-hist aria-label="Game history"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    </div>
    <div class="stacks" style="--n:${v.suits.length}">${v.suits.map(spot).join('')}</div>
    ${order.map((p, i) => `
      <div class="row" data-p="${p}">
        <div class="who"><b>${esc(opts.labels?.[p] ?? 'P' + p)}</b>${i === 0 ? tag('next', 'next') : ''}${turnTag(p)}${lastClue && lastClue.player === p ? tag('gave the last clue', 'clued') : ''}</div>
        <div class="hand">${S.hands[p].map((o, j) => `<button class="slot" data-target="${p}" ${disabled} aria-label="Give P${p} a clue (slot ${j + 1})">${face(S, o, cls(o))}<small>${j + 1}</small>${mind(o)}</button>`).join('')}</div>
      </div>`).join('')}
    <div class="row me" data-p="${viewer}">
      <div class="who"><b>You</b> <span class="lg">P${viewer}</span>${turnTag(viewer)}${opts.canAct ? '<span class="lg"> · tap a card to play or discard it</span>' : ''}</div>
      <div class="hand">${S.hands[viewer].map((o, j) => `<button class="slot" data-card="${o}" ${disabled} aria-label="Your slot ${j + 1}">${opts.reveal ? face(S, o, cls(o)) : back(S, o, cls(o))}<small>${j + 1}</small>${mind(o)}</button>`).join('')}</div>
    </div>
    ${opts.caption ? `<div class="caption">${opts.caption}</div>` : ''}
    ${opts.minds ? `<div class="caption">What each player thinks their own cards are<small>Up to three readings each, most likely first. Red: that player has it wrong. ? means the clues say little yet.</small></div>` : ''}`;
}

/** The shared move picker: card actions and the clue picker. Returns HTML; wire with wirePicker. */
function pickerHTML(S, viewer, sel){
  if (sel?.type === 'card') {
    const slot = S.hands[viewer].indexOf(sel.order) + 1;
    const full = S.clueTokens >= S.config.maxClueTokens;
    return `<div class="pophead"><h2>Your slot ${slot}</h2><button class="ib sm" data-act="cancel" aria-label="Close">×</button></div><p class="muted">${esc(knowText(S, sel.order))}</p>
      <div class="go"><button data-act="play">Play it</button><button class="alt" data-act="discard" ${full ? 'disabled' : ''}>Discard it</button><button class="alt" data-act="cancel">Cancel</button></div>
      ${full ? '<p class="muted">You can’t discard with all 8 clues available.</p>' : ''}`;
  }
  const t = sel.target, none = S.clueTokens === 0;
  const same = (a, b) => a && b && a.kind === b.kind && (a.suit ?? a.rank) === (b.suit ?? b.rank);
  const chip = cl => {
    const n = H.clueTouches(S, t, cl).length;
    const style = cl.kind === 'suit' ? `style="background:${clueBg(cl.suit)}"` : '';
    return `<button class="chip ${cl.kind === 'suit' ? 'c' : ''} ${same(cl, sel.clue) ? 'on' : ''}" ${style} ${n && !none ? '' : 'disabled'} data-clue='${esc(JSON.stringify(cl))}' aria-label="${esc(H.clueName(cl))}">${esc(H.clueName(cl))}</button>`;
  };
  const touched = sel.clue ? H.clueTouches(S, t, sel.clue).map(o => S.hands[t].indexOf(o) + 1) : [];
  const name = sel.clue ? H.clueName(sel.clue) : '';
  const rb = S.config.rainbowSuits.length ? ' Rainbow cards (jellyfish) are touched by every colour clue.'
    : S.config.suits.includes('rainbow') ? ' Rainbow (the jellyfish) is its own colour, and every rainbow card is unique.' : '';
  return `<div class="pophead"><h2>Clue P${t}</h2><button class="ib sm" data-act="cancel" aria-label="Close">×</button></div>
    <p class="muted">${none ? 'No clue tokens left.' : sel.clue ? `${esc(name[0].toUpperCase() + name.slice(1))} touches slot${touched.length > 1 ? 's' : ''} ${touched.join(', ')}.` : `Pick a colour or a number.<span class="hint"> Options that touch nothing are greyed out.${rb}</span>`}</p>
    <div class="chips row" style="--n:${H.clueableSuits(S.config).length}">${H.clueableSuits(S.config).map(s => chip({kind:'suit', suit:s})).join('')}</div>
    <div class="chips row" style="--n:5">${[1,2,3,4,5].map(r => chip({kind:'rank', rank:r})).join('')}</div>
    <div class="go"><button data-act="give" ${sel.clue ? '' : 'disabled'}>Give clue</button><button class="alt" data-act="cancel">Cancel</button></div>`;
}
function wirePicker(root, sel, onAction, onChange){
  root.querySelectorAll('[data-clue]').forEach(b => b.onclick = () => { sel.clue = JSON.parse(b.dataset.clue); onChange(); });
  root.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
    const act = b.dataset.act;
    if (act === 'cancel') return onAction(null);
    if (act === 'play' || act === 'discard') return onAction({type: act, cardOrder: sel.order});
    if (act === 'give') return onAction({type:'clue', target: sel.target, clue: sel.clue});
  });
}
/** The move picker as a small pop-up next to the hand or card you tapped. Tap outside it, or ×, to back out. */
let popCancel = null;
function removePop(){ $('pickpop')?.remove(); popCancel = null; }
function showPop(S, viewer, sel, onAction, onChange){
  removePop();
  const pop = document.createElement('div');
  pop.id = 'pickpop'; pop.className = 'ppop'; pop.setAttribute('role', 'dialog');
  pop.innerHTML = pickerHTML(S, viewer, sel);
  pop.querySelector('[data-act=cancel]:not(.sm)')?.remove();
  document.body.append(pop);
  wirePicker(pop, sel, onAction, onChange);
  popCancel = () => onAction(null);
  pop.setAttribute('aria-label', pop.querySelector('h2')?.textContent || 'Move');
  // Next to the hand (a clue) or the card (your own), below it if it fits, else above.
  const stage = $('stage');
  const anchor = sel.type === 'card' ? stage.querySelector(`.card[data-o="${sel.order}"]`)?.closest('.slot') || stage.querySelector(`.card[data-o="${sel.order}"]`)
    : stage.querySelector(`[data-target="${sel.target}"]`)?.closest('.hand');
  const r = anchor?.getBoundingClientRect(), w = Math.min(380, innerWidth - 16);
  pop.style.width = w + 'px';
  const h = pop.offsetHeight;
  if (!r) { pop.classList.add('docked'); return; }
  let left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2));
  let top = r.bottom + 8;
  if (top + h > innerHeight - 8) top = r.top - h - 8;
  if (top < 8) { pop.classList.add('docked'); return; }
  pop.style.left = left + 'px'; pop.style.top = (top + scrollY) + 'px';
  const ax = Math.max(16, Math.min(w - 16, r.left + r.width / 2 - left));
  pop.style.setProperty('--ax', ax + 'px'); pop.classList.add(top > r.top ? 'below' : 'above');
}
// Tapping anywhere outside the pop-up backs out (tapping another hand or card switches to it).
addEventListener('pointerdown', e => {
  const pop = $('pickpop'); if (!pop || !popCancel) return;
  if (pop.contains(e.target) || e.target.closest('[data-target],[data-card]')) return;
  const f = popCancel; removePop(); f();
}, true);
addEventListener('resize', () => { if ($('pickpop')) render(); });
function wireTable(onTarget, onCard){
  $('stage').querySelectorAll('[data-target]').forEach(b => b.onclick = () => onTarget(+b.dataset.target));
  $('stage').querySelectorAll('[data-card]').forEach(b => b.onclick = () => onCard(+b.dataset.card));
}
function sheet(open){ $('coach').classList.toggle('open', open); document.body.classList.toggle('sheet', open); }
function contextHTML(S, viewer, log, openLog, jump){
  const hz = humanizer(viewer), from = Math.max(0, log.length - 8);
  // In a puzzle each move opens the history at that point (k = move number).
  const items = log.slice(-8).map((l, j) => `<li class="${new RegExp(`\\bP${viewer}\\b`).test(l) ? 'you' : ''}">${jump ? `<button class="logjump" data-k="${from + j + 1}">${hz(l)}</button>` : hz(l)}</li>`).join('');
  const v = H.getPlayerView(S, viewer);
  const discards = v.discardPile.map(d => `<span style="background:${TINT[d.suit]}">${icon(d.suit)}${d.rank}</span>`).join('') || '<span class="muted">None yet</span>';
  return `<details ${openLog ? 'open' : ''}><summary>Last moves</summary><ol class="log">${items || '<li class="muted">No moves yet</li>'}</ol></details>
    <details><summary>Discard pile (${v.discardPile.length})</summary><div class="disc">${discards}</div></details>`;
}

// ------------------------------------------------------------------ app state
let all = [];
let mode = 'puzzles';
let filter = 'all';
// Number of players to show ('all', '2', '3' or '4'), remembered between visits.
let players = (() => { try { return localStorage.getItem('waterrest-players') || 'all'; } catch { return 'all'; } })();
// The puzzle session is shared by Puzzles, Learn and Daily.
let ps = null; // {list, idx, P, S, sel, result, replay, report, ctx}
let lesson = null; // {L, intro}
let guideOpen = null, guideScrolled = false; // a convention to open and show on the Learn tab (from #guide-<id>)
let game = null; // {S, setup, coach, sel, feedback, hint, timer, log}

function filtered(){
  const base = filter === 'mine' ? minePuzzles() : filter === 'review' ? dueForReview() : all;
  const byPlayers = players === 'all' ? base : base.filter(p => String(p.setup.numPlayers) === players);
  const list = filter === 'all' || filter === 'mine' || filter === 'review' ? byPlayers
    : filter === 'open' ? byPlayers.filter(p => prog.done[p.id] !== 'correct')
    : filter === 'noted' ? byPlayers.filter(p => noteOf(p.id))
    : filter === 'rainbow' ? byPlayers.filter(isRainbowGame)
    : filter.startsWith('tag:') ? byPlayers.filter(p => guideById(filter.slice(4))?.test?.(p))
    : byPlayers.filter(p => filter.split(',').includes(p.category));
  if (list.length) return list;
  const anyPlayers = players === 'all' ? all : all.filter(p => String(p.setup.numPlayers) === players);
  return anyPlayers.length ? anyPlayers : all; // never an empty set
}
/** A random puzzle from the list, preferring ones not solved yet. */
function randomIndex(list){
  const idx = list.map((_, i) => i), open = idx.filter(i => prog.done[list[i].id] !== 'correct');
  const pool = open.length ? open : idx;
  return pool[Math.floor(Math.random() * pool.length)] ?? 0;
}
/** Finds a puzzle by code (WR-…, MY-…), id, or its number in the current list. */
function findPuzzle(q){
  q = q.trim();
  if (!q) return false;
  const up = q.toUpperCase().replace(/^#/, '');
  if (/^(WR|MY)-?[A-Z0-9]{5,6}$/.test(up)) { location.hash = up.includes('-') ? up : up.slice(0, 2) + '-' + up.slice(2); return true; }
  if (/^\d+$/.test(up)) { const list = filtered(), n = +up; if (n >= 1 && n <= list.length) { openPuzzle(list, n - 1, {kind:'browse'}); return true; } return false; }
  const low = q.toLowerCase(), hit = all.find(p => p.id === low) || all.find(p => p.id.includes(low));
  if (hit) { filter = 'all'; openPuzzle(all, all.indexOf(hit), {kind:'browse'}); return true; }
  return false;
}
function openPuzzle(list, idx, ctx){
  idx = (idx + list.length) % list.length;
  const P = list[idx];
  if (ps?.tl?.timer) clearInterval(ps.tl.timer);
  sheetMin = false;
  ps = {list, idx, P, S: H.loadPuzzle(P), sel: null, result: null, tl: null, report: null, rated: null, ctx, log: puzzleLog(P)};
  if (P.actions.length) { ps.tl = puzzleTL(); if (tlPrefs.why) loadWhy(); }
  if (ctx.kind === 'browse') history.replaceState(null, '', '#' + P.code);
  render(); scrollTo({top: 0});
}

/** Numbered, readable moves before the puzzle (rebuilt so blind plays are called out). */
function puzzleLog(P){
  let g = H.createGame({...P.setup});
  return P.actions.map((a, i) => { const next = H.applyAction(g, a), line = `${i + 1}. ${moveText(g, next.history.at(-1))}`; g = next; return line; });
}

// ------------------------------------------------------------------ puzzle view (Puzzles, Learn, Daily)
function marksFor(){
  const {S, P, result, sel} = ps;
  const m = {ans: new Set(), mine: new Set(), hit: new Set(), sel: sel?.type === 'card' ? sel.order : null};
  const touched = a => a.type === 'clue' ? H.clueTouches(S, a.target, a.clue) : [a.cardOrder];
  if (result) {
    P.answers.forEach(a => touched(a).forEach(o => m.ans.add(o)));
    if (result.verdict !== 'correct') touched(result.chosen.action).forEach(o => m.mine.add(o));
  } else if (sel?.type === 'clue' && sel.clue) H.clueTouches(S, sel.target, sel.clue).forEach(o => m.hit.add(o));
  return m;
}

// ------------------------------------------------------------------ puzzle codes
// A short, stable code per puzzle (WR-7K3QX), derived from its id, for links and reports.
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function puzzleCode(id){
  let h = 2166136261;
  for (const ch of id) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  let out = '';
  for (let i = 0; i < 5; i++) { out += CODE_CHARS[h % CODE_CHARS.length]; h = Math.floor(h / CODE_CHARS.length); }
  return 'WR-' + out;
}
const byCode = new Map();
const COPY_ICON = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="6" y="6" width="10" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4 13V5a2 2 0 0 1 2-2h7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
function codeChip(code){
  return `<button class="code" data-copy="${esc(code)}" aria-label="Copy puzzle code ${esc(code)}"><span class="codetext">${esc(code)}</span>${COPY_ICON}<span class="copied" aria-live="polite"></span></button>`;
}
function pidHTML(P){
  return `<p class="pid">Puzzle ${codeChip(P.code)} <button class="link" data-pid="report">Report a problem</button></p>`;
}
/** Copies text; if the browser refuses, selects it on screen so it can be copied by hand. */
async function copyText(text, el){
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  try {
    const t = document.createElement('textarea');
    t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;opacity:0';
    document.body.append(t); t.select();
    const ok = document.execCommand('copy'); t.remove();
    if (ok) return true;
  } catch {}
  const span = el?.querySelector('.codetext');
  if (span) { const r = document.createRange(); r.selectNodeContents(span); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
  return false;
}
function wireCopy(root){
  root.querySelectorAll('[data-copy]').forEach(b => b.onclick = async () => {
    const ok = await copyText(b.dataset.copy, b);
    b.querySelector('.copied').textContent = ok ? 'Copied' : 'Selected: copy it';
    b.classList.add('done');
    setTimeout(() => { b.classList.remove('done'); b.querySelector('.copied').textContent = ''; }, 1800);
  });
}
function wirePid(){
  wireCopy($('coach'));
  $('coach').querySelectorAll('[data-pid]').forEach(b => b.onclick = () => {
    if (b.dataset.pid === 'report') { ps.report = {}; ps.tl = null; return render(); }
  });
}

// ------------------------------------------------------------------ timeline (shared by puzzles and bot games)
// A timeline is every state of a game from the deal, stepped with pinned ‹ › controls.
// T = {kind: 'puzzle'|'game', states, lines, start, k, timer, viewer, reveal, verified, labels}
const phone = () => innerWidth < 600;
const activeTL = () => (mode === 'play' ? game?.tl : (ps && (mode === 'puzzles' || ps.ctx.kind === mode) ? ps.tl : null)) || null;
const toAction = h => h.type === 'clue' ? {type:'clue', target:h.target, clue:h.clue} : {type:h.type, cardOrder:h.card.order};

// Why each move was made, per deal (built by scripts/add-why.ts): [table note, bot's reason] per move.
let whyData = null, whyLoading = null;
const dealOf = id => /^\d+p-[a-z]+-s\d+/.exec(id || '')?.[0] ?? null;
function loadWhy(){
  if (whyData || whyLoading) return whyLoading;
  whyLoading = fetch('why.json').then(r => r.ok ? r.json() : {}).catch(() => ({})).then(d => { whyData = d; whyLoading = null; if (activeTL()) render(); });
  return whyLoading;
}
let tlPrefs = (() => { try { return {why: true, minds: false, ...JSON.parse(localStorage.getItem('waterrest-tlprefs') || '{}')}; } catch { return {why: true, minds: false}; } })();
function setTlPref(k){ tlPrefs[k] = !tlPrefs[k]; try { localStorage.setItem('waterrest-tlprefs', JSON.stringify(tlPrefs)); } catch {} if (tlPrefs.why) loadWhy(); }
/** The reasons for move i (0-based) of a timeline, as HTML, or ''. */
function whyHTML(T, i){
  if (!tlPrefs.why || !T.deal || !whyData) return '';
  const w = whyData[T.deal]?.[i]; if (!w) return '';
  const hz = humanizer(T.viewer), [table, bot] = w, who = T.states[i]?.currentPlayer;
  const seat = who === T.viewer ? 'your seat' : `P${who}’s seat`;
  return `<span class="tlwhy">${table ? `<b>Table:</b> ${hz(table)}` : ''}${table && bot ? '<br>' : ''}${bot ? `<b>Rules, from ${seat}:</b> ${hz(bot)}` : ''}</span>`;
}
function tlTogglesHTML(short){
  return short
    ? `<div class="tltoggles"><button class="chip" data-tg="why" aria-pressed="${tlPrefs.why}">Why: ${tlPrefs.why ? 'on' : 'off'}</button><button class="chip" data-tg="minds" aria-pressed="${tlPrefs.minds}">What they think: ${tlPrefs.minds ? 'on' : 'off'}</button></div>`
    : `<div class="tltoggles"><button class="link" data-tg="why" aria-pressed="${tlPrefs.why}">${tlPrefs.why ? 'Hide' : 'Show'} why each move was made</button><button class="link" data-tg="minds" aria-pressed="${tlPrefs.minds}">${tlPrefs.minds ? 'Hide' : 'Show'} what each player thinks</button></div>`;
}
function wireTlToggles(root){
  root.querySelectorAll('[data-tg]').forEach(b => b.onclick = () => { setTlPref(b.dataset.tg); render(); });
}
function buildTL(setup, moves, extra){
  let g = H.createGame({...setup});
  const states = [g], lines = [];
  for (const a of moves) { const next = H.applyAction(g, a); lines.push(moveText(g, next.history.at(-1))); states.push(next); g = next; }
  return {states, lines, timer: null, ...extra};
}
/** A puzzle's timeline: the moves before it, and after answering, what came next. */
function puzzleTL(){
  const P = ps.P;
  return buildTL(P.setup, ps.result ? [...P.actions, ...P.future] : [...P.actions],
    {kind: 'puzzle', start: P.actions.length, viewer: P.viewer, reveal: !!ps.result, verified: ps.result ? P.verified : null, deal: P.mine ? null : dealOf(P.id), k: P.actions.length});
}
/** The history strip on the live puzzle: the last move, a step back, and a replay from the deal. */
function histStripHTML(){
  const T = ps.tl; if (!T) return '';
  const N = T.lines.length, hz = humanizer(T.viewer);
  return `<div class="hstrip">
      <button class="ib big" data-h="prev" aria-label="Step back through the moves">‹</button>
      <div class="htext"><small>History · move ${N} of ${N}<span class="hint"> · ‹ steps back</span></small><b>${hz(T.lines[N - 1])}</b>${whyHTML(T, N - 1)}</div>
      <button class="ib" data-h="watch" aria-label="Watch the game from the deal" title="Watch from the deal">▶</button>${noteBtn('Note on this puzzle (N)')}
    </div>`;
}
/** On phones the history strip is pinned to the bottom of the screen, next to the table: no scrolling. */
function updateHbar(){
  let bar = $('hbar');
  const show = innerWidth < 900 && !!ps && (mode === 'puzzles' || ps.ctx.kind === mode) && atPuzzle() && !ps.sel && !ps.report;
  document.body.classList.toggle('hbar', !!show);
  if (!show) { if (bar) bar.hidden = true; return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'hbar'; bar.setAttribute('role', 'navigation'); bar.setAttribute('aria-label', 'Game history'); document.body.append(bar); }
  const T = ps.tl, N = T.lines.length, hz = humanizer(T.viewer);
  bar.hidden = false;
  bar.innerHTML = `<button class="ib big" data-h="prev" aria-label="Step back through the moves">‹</button>
    <button class="htext" data-h="prev" aria-label="Step back"><small>Move ${N} of ${N} · last move</small><b>${hz(T.lines[N - 1])}</b></button>
    <button class="ib" data-h="watch" aria-label="Watch the game from the deal">▶</button>${noteBtn('Note on this puzzle')}`;
  wireStrip(bar); wireNoteBtns(bar);
}
function wireStrip(root){
  root.querySelectorAll('[data-h=prev],[data-h=watch]').forEach(b => b.onclick = () => b.dataset.h === 'prev' ? timelineControl('prev') : openTimeline(0, true));
  root.querySelectorAll('.logjump').forEach(b => b.onclick = () => { ps.tl ||= puzzleTL(); timelineControl('seek', +b.dataset.k); });
}
/** Before answering, the history is always at hand: at the puzzle position it's the live puzzle. */
const atPuzzle = () => ps?.tl?.kind === 'puzzle' && !ps.result && !ps.tl.whatif && ps.tl.k === ps.tl.start;
function openTimeline(k, autoplay){
  const P = ps.P;
  ps.tl = buildTL(P.setup, ps.result ? [...P.actions, ...P.future] : [...P.actions],
    {kind: 'puzzle', start: P.actions.length, viewer: P.viewer, reveal: !!ps.result, verified: ps.result ? P.verified : null, deal: P.mine ? null : dealOf(P.id)});
  if (tlPrefs.why) loadWhy();
  ps.tl.k = k ?? ps.tl.start;
  ps.sel = null;
  render();
  if (autoplay) timelineControl('auto');
}
/** A bot game's timeline. The bots wait while you look back. */
function openGameTimeline(){
  clearTimeout(game.timer);
  const moves = game.S.history.map(toAction);
  const labels = Object.fromEntries(Array.from({length: game.S.config.numPlayers}, (_, p) => [p, p === 0 ? 'You' : `Bot P${p}`]));
  game.tl = buildTL(game.setup, moves, {kind: 'game', start: moves.length, viewer: 0, reveal: game.S.status !== 'ongoing', verified: null, labels});
  game.tl.k = game.tl.start;
  game.sel = null;
  render();
}
function openHistoryView(){
  if (mode === 'play' && game) return game.tl ? null : openGameTimeline();
  if (ps && !ps.tl) openTimeline(ps.P.actions.length, false);
}

function timelineStage(){
  const T = activeTL(), k = T.k, N = T.states.length - 1, hz = humanizer(T.viewer);
  const marks = {hit: new Set()};
  let caption = `The deal<small>Move 0 of ${N}</small>`;
  if (k > 0) {
    const h = T.states[k].history.at(-1);
    if (h.type === 'clue') h.touched.forEach(o => marks.hit.add(o));
    caption = `${hz(T.lines[k - 1])}<small>${tlNotes(T).join(' · ')}</small>${whyHTML(T, k - 1)}`;
  }
  const phase = T.kind === 'game' ? (k === T.start ? 'Now' : 'Earlier') : k < T.start ? 'Earlier' : k === T.start ? 'Puzzle position' : 'After the answer';
  // Your own cards' readings stay hidden until you've answered: they'd give the puzzle away.
  const minds = tlPrefs.minds ? mindsOf(T.states[k], T.viewer, !T.reveal) : null;
  $('stage').innerHTML = tableHTML(T.states[k], T.viewer, {marks, reveal: T.reveal, labels: T.labels, badge: `Timeline · ${phase}`, caption, minds});
}
function tlNotes(T){
  const N = T.states.length - 1, notes = [`Move ${T.k} of ${N}`];
  if (T.kind === 'puzzle') {
    if (T.k === T.start) notes.push('puzzle position');
    else if (T.k === T.start + 1) notes.push(T.firstLabel || 'the answer');
    if (T.verified && T.k === N && N > T.start) notes.push(`paid off: ${humanizer(T.viewer)(T.verified)}`);
    if (T.endNote && T.k === N) notes.push(esc(T.endNote));
  } else if (T.k === T.start) notes.push('now');
  return notes;
}

/** The pinned player: big ‹ › at the sides, the move in the middle, and a row of smaller controls. */
function timelineBar(){
  const T = activeTL(), N = T.states.length - 1, hz = humanizer(T.viewer);
  const text = T.k === 0 ? 'The deal' : hz(T.lines[T.k - 1]);
  const jump = T.kind === 'puzzle' ? 'Jump to the puzzle position' : 'Jump to now';
  $('coach').innerHTML = `<div class="tlbar">
      <div class="tlnav">
        <button class="ib big" data-t="prev" aria-label="Previous move" ${T.k === 0 ? 'disabled' : ''}>‹</button>
        <div class="tltext"><b>${text}</b><small>${tlNotes(T).join(' · ')}</small>${T.k > 0 ? whyHTML(T, T.k - 1) : ''}</div>
        <button class="ib big" data-t="next" aria-label="Next move" ${T.k === N ? 'disabled' : ''}>›</button>
      </div>
      <input type="range" id="tlRange" min="0" max="${N}" step="1" value="${T.k}" aria-label="Move number">
      <div class="tlbtns">
        <button class="ib main" data-t="auto" aria-label="${T.timer ? 'Pause' : 'Play'}">${T.timer ? '❚❚' : '▶'}</button>
        <button class="ib" data-t="start" aria-label="${jump}">⤓</button>
        <button class="ib" data-t="list" aria-label="All moves and the discard pile"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h12M8 12h12M8 18h12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="4" cy="6" r="1.4" fill="currentColor"/><circle cx="4" cy="12" r="1.4" fill="currentColor"/><circle cx="4" cy="18" r="1.4" fill="currentColor"/></svg></button>
        ${T.kind === 'puzzle' ? noteBtn('Note this move') : ''}
        <button class="ib" data-t="close" aria-label="Close the timeline">×</button>
      </div>${tlTogglesHTML(true)}</div>`;
  const c = $('coach');
  wireTlToggles(c); wireNoteBtns(c);
  // The reason is clamped to two lines on a phone; tap it to read it all.
  c.querySelectorAll('.tlwhy').forEach(w => w.onclick = () => w.classList.toggle('full'));
  c.querySelectorAll('[data-t]').forEach(b => b.onclick = () => b.dataset.t === 'list' ? openHistory() : timelineControl(b.dataset.t));
  $('tlRange').oninput = e => timelineControl('seek', +e.target.value);
}
/** On wider screens the coach panel holds the same player plus the full move list. */
function timelineCoach(head){
  const T = activeTL(), N = T.states.length - 1, hz = humanizer(T.viewer);
  const markText = T.kind === 'puzzle' ? 'Your puzzle starts here' : 'Now';
  const items = T.lines.map((l, i) => `${i === T.start && T.kind === 'puzzle' ? `<li class="mark">${markText}</li>` : ''}<li><button class="tlmove" data-k="${i + 1}">${i + 1}. ${hz(l)}${whyHTML(T, i)}</button></li>`).join('')
    + (T.start === T.lines.length && T.kind === 'puzzle' ? `<li class="mark">${markText}</li>` : '');
  const closeText = T.kind === 'game' ? 'Back to the game' : ps.result ? 'Back to the answer' : 'Back to the puzzle';
  $('coach').innerHTML = `${head}<h2>Timeline</h2>
    <div class="tlbar flat">
      <div class="tlnav"><button class="ib big" data-t="prev" aria-label="Previous move">‹</button><div class="tltext"><b id="tlMove"></b><small id="tlText"></small></div><button class="ib big" data-t="next" aria-label="Next move">›</button></div>
      <input type="range" id="tlRange" min="0" max="${N}" step="1" aria-label="Move number">
      <div class="tlbtns"><button class="ib main" data-t="auto" aria-label="Play">▶</button><button class="ib" data-t="start" aria-label="${T.kind === 'puzzle' ? 'Jump to the puzzle position' : 'Jump to now'}">⤓</button>${T.kind === 'puzzle' ? noteBtn('Note this move (N)') : ''}</div>
    </div>${tlTogglesHTML()}
    <ol class="log tl"><li><button class="tlmove" data-k="0">0. The deal</button></li>${items}</ol>
    <div class="go"><button class="alt" data-t="close">${closeText}</button></div>`;
  const c = $('coach');
  wireTlToggles(c); wireNoteBtns(c);
  c.querySelectorAll('[data-t]').forEach(b => b.onclick = () => timelineControl(b.dataset.t));
  c.querySelectorAll('[data-k]').forEach(b => b.onclick = () => timelineControl('seek', +b.dataset.k));
  $('tlRange').oninput = e => timelineControl('seek', +e.target.value);
  timelineCoachState();
}
function timelineCoachState(){
  const T = activeTL(), N = T.states.length - 1, c = $('coach'), hz = humanizer(T.viewer);
  const r = $('tlRange'); if (r) r.value = T.k;
  const m = $('tlMove'); if (m) m.innerHTML = T.k === 0 ? 'The deal' : hz(T.lines[T.k - 1]);
  const t = $('tlText'); if (t) t.innerHTML = tlNotes(T).join(' · ');
  c.querySelectorAll('[data-k]').forEach(b => b.classList.toggle('cur', +b.dataset.k === T.k));
  const prev = c.querySelector('[data-t="prev"]'), next = c.querySelector('[data-t="next"]'), auto = c.querySelector('[data-t="auto"]');
  if (prev) prev.disabled = T.k === 0;
  if (next) next.disabled = T.k === N;
  if (auto) { auto.textContent = T.timer ? '❚❚' : '▶'; auto.setAttribute('aria-label', T.timer ? 'Pause' : 'Play'); }
  // Keep the current move in view inside the list only, never scrolling the page or the panel.
  const cur = c.querySelector('.tlmove.cur'), list = c.querySelector('.tl');
  if (cur && list) list.scrollTop = Math.max(0, cur.parentElement.offsetTop - list.clientHeight / 2);
}
function timelineControl(t, value){
  const T = activeTL(); if (!T) return;
  const N = T.states.length - 1, from = T.k;
  const stop = () => { clearInterval(T.timer); T.timer = null; };
  if (t === 'prev') { stop(); T.k = Math.max(0, T.k - 1); }
  if (t === 'next') { stop(); T.k = Math.min(N, T.k + 1); }
  if (t === 'seek') { stop(); T.k = Math.min(N, Math.max(0, value)); }
  if (t === 'start') { stop(); T.k = T.start; }
  if (t === 'close') {
    stop();
    if (T.kind === 'game') { game.tl = null; render(); botTurn(); }
    else if (!ps.result && !T.whatif && ps.P.actions.length) { T.k = T.start; render(); }
    else { ps.tl = null; render(); }
    return;
  }
  if (t === 'auto') {
    if (T.timer) stop();
    else {
      if (T.k >= N) T.k = T.kind === 'puzzle' && T.verified ? T.start : 0;
      T.timer = setInterval(() => {
        if (activeTL() !== T) return clearInterval(T.timer);
        const f = T.k; T.k++; if (T.k >= N) stop();
        timelineRefresh(f);
      }, 1500);
    }
  }
  // The live puzzle and the timeline are different screens: crossing the puzzle position redraws fully.
  if (T.kind === 'puzzle' && ps && !ps.result && !T.whatif && (from === T.start) !== (T.k === T.start)) { if (T.k === T.start) stopTL(T); render(); return; }
  // Only single steps animate; jumps and slider drags just redraw.
  timelineRefresh(t === 'prev' || t === 'next' ? from : null);
}
function stopTL(T){ clearInterval(T.timer); T.timer = null; }
function timelineRefresh(from){
  const T = activeTL(), rects = cardRects();
  timelineStage();
  if (phone()) timelineBar(); else timelineCoachState();
  updateFab();
  updateNoteSheet();
  if (from != null && from === T.k - 1) animateMove(T.states[from], T.states[T.k], rects);
  else document.querySelectorAll('.ghost').forEach(g => g.remove());
}

// ------------------------------------------------------------------ move animations
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const cardRects = () => new Map([...$('stage').querySelectorAll('.card[data-o]')].map(e => [+e.dataset.o, e.getBoundingClientRect()]));
/**
 * Animates the move that took `before` to `after`, from card positions captured before the redraw:
 * a played card flies to its stack, a misplay to the strike counter, a discard into the clue tokens,
 * clued cards bounce under a tag naming the clue, and the drawn card slides in while the hand shuffles over.
 */
function animateMove(before, after, rects){
  document.querySelectorAll('.ghost').forEach(g => g.remove());
  if (calm() || !rects) return;
  const h = after.history.at(-1), stage = $('stage');
  if (!h) return;
  const at = o => stage.querySelector(`.card[data-o="${o}"]`);
  const pulse = sel => stage.querySelector(sel)?.animate([{transform: 'scale(1)'}, {transform: 'scale(1.25)'}, {transform: 'scale(1)'}], {duration: 450, delay: 380, easing: 'ease-out'});

  function tag(sel, text, bg){
    const row = stage.querySelector(sel); if (!row) return;
    const chip = document.createElement('span');
    chip.className = 'cluechip'; chip.textContent = text; if (bg) chip.style.background = bg;
    row.append(chip);
    chip.animate([{opacity: 0, transform: 'translate(-50%,8px) scale(.8)'}, {opacity: 1, transform: 'translate(-50%,0) scale(1)', offset: .2}, {opacity: 1, transform: 'translate(-50%,0) scale(1)', offset: .8}, {opacity: 0, transform: 'translate(-50%,-6px)'}],
      {duration: 1300, easing: 'ease-out'}).onfinish = () => chip.remove();
  }
  if (h.type === 'clue') {
    h.touched.forEach((o, i) => at(o)?.animate(
      [{transform: 'translateY(0) scale(1)'}, {transform: 'translateY(-16px) scale(1.08)'}, {transform: 'translateY(-8px) scale(1)'}],
      {duration: 520, delay: i * 70, easing: 'cubic-bezier(.3,1.4,.5,1)'}));
    tag(`.row[data-p="${h.target}"] .hand`, `clue ${H.clueName(h.clue)}`, h.clue.kind === 'suit' ? clueBg(h.clue.suit) : null);
    pulse('.tokens');
    return;
  }

  // A blind play gets a tag over the hand it came from.
  if (h.type === 'play' && !before.knowledge[h.card.order]?.clued) tag(`.row[data-p="${h.player}"] .hand`, `blind · slot ${h.slot + 1}`, '#ffefc2');
  // The card that left the hand flies from where it was.
  const from = rects.get(h.card.order);
  let target = h.type === 'play' && h.success ? stage.querySelector(`.spot[data-suit="${h.card.suit}"] .card`)
    : stage.querySelector(h.type === 'play' ? '.fuse' : '.tokens');
  if (from && target) {
    const to = target.getBoundingClientRect();
    const ghost = document.createElement('div');
    ghost.className = 'ghost';
    ghost.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px`;
    ghost.innerHTML = face(before, h.card.order, '');
    document.body.append(ghost);
    const landing = h.type === 'play' && h.success;
    if (landing) target.style.visibility = 'hidden';
    const dx = to.left + to.width / 2 - (from.left + from.width / 2), dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const sc = landing ? to.width / from.width : 0.35;
    const frames = h.type === 'play' && !h.success
      ? [{transform: 'none'}, {transform: 'translate(-6px,0) rotate(-6deg)', offset: .12}, {transform: 'translate(6px,0) rotate(6deg)', offset: .24}, {transform: 'none', offset: .34}, {transform: `translate(${dx}px,${dy}px) scale(${sc}) rotate(12deg)`, opacity: .2}]
      : [{transform: 'none'}, {transform: `translate(${dx * .5}px,${dy * .5 - 30}px) scale(${(1 + sc) / 2})`, offset: .5}, {transform: `translate(${dx}px,${dy}px) scale(${sc})`, opacity: landing ? 1 : .15}];
    const ms = h.type === 'play' && !h.success ? 800 : 620;
    let done = false;
    const finish = () => {
      if (done) return; done = true;
      ghost.remove();
      if (landing) { target.style.visibility = ''; target.animate([{transform: 'scale(1.15)'}, {transform: 'scale(1)'}], {duration: 260, easing: 'ease-out'}); }
    };
    ghost.animate(frames, {duration: ms, easing: 'cubic-bezier(.4,0,.2,1)'}).onfinish = finish;
    setTimeout(finish, ms + 250); // in case the animation is interrupted
    if (h.type === 'play' && !h.success) pulse('.fuse');
    if (h.type === 'discard') pulse('.tokens');
  }

  // The hand slides over to close the gap, and the drawn card drops in.
  const hand = after.hands[h.player];
  for (const o of hand) {
    const el = at(o), was = rects.get(o);
    if (!el) continue;
    if (o === h.drew || !was) {
      el.animate([{opacity: 0, transform: 'translateY(-22px) scale(.9)'}, {opacity: 1, transform: 'none'}], {duration: 420, delay: 420, easing: 'ease-out', fill: 'backwards'});
    } else {
      const now = el.getBoundingClientRect(), dx = was.left - now.left;
      if (Math.abs(dx) > 1) el.animate([{transform: `translateX(${dx}px)`}, {transform: 'none'}], {duration: 380, delay: 200, easing: 'ease-in-out', fill: 'backwards'});
    }
  }
}

// ------------------------------------------------------------------ history list (behind the list icon)
let lastFocus = null;
// The discard pile, by colour, marking numbers that are gone for good.
function openTrash(){
  const src = historySource(); if (!src) return;
  const S = src.S, v = H.getPlayerView(S, src.viewer);
  const rows = v.suits.map(s => {
    const ranks = [1, 2, 3, 4, 5].map(r => {
      const out = v.discardPile.filter(d => d.suit === s && d.rank === r).length;
      if (!out) return '';
      const gone = out >= H.copiesOf(S.config, s, r);
      return `<span class="tr ${gone ? 'gone' : ''}" title="${gone ? 'all copies gone' : ''}">${r}${out > 1 ? `×${out}` : ''}</span>`;
    }).join('');
    const top = H.maxReachableRank(S, s);
    return `<div><span class="disc-ic" style="background:${TINT[s]}">${icon(s)}</span><b>${esc(s)}</b> ${ranks || '<span class="muted">—</span>'}${top < 5 ? ` <span class="muted">· stops at ${top}</span>` : ''}</div>`;
  }).join('');
  $('pop').innerHTML = `<div class="popcard" role="document">
      <div class="pophead"><h2 id="popTitle">Discard pile <span class="muted" style="font-weight:500">${v.discardPile.length}</span></h2><button class="x" data-pop="close" aria-label="Close">×</button></div>
      <div class="discs">${rows}</div>
      <p class="muted" style="margin-top:10px"><span class="tr gone">3</span> all copies gone · <i class="lastmark inline">!</i> on a card: it’s the last copy · ✓ on a stack: it can’t go any higher</p>
    </div>`;
  lastFocus = document.activeElement;
  $('pop').hidden = false; document.body.classList.add('popped');
  $('pop').querySelector('.x').focus();
  $('pop').querySelector('[data-pop]').onclick = closeHistory;
}

function historySource(){
  const T = activeTL();
  if (T) return {kind: T.kind, S: T.states[T.k], viewer: T.viewer, lines: T.lines.map((l, i) => `${i + 1}. ${l}`), code: T.kind === 'puzzle' ? ps.P.code : null, current: T.k};
  if (mode === 'play' && game) return {kind: 'game', S: game.S, viewer: 0, lines: game.S.history.map((_, i) => String(i + 1))};
  if (ps && (mode === 'puzzles' || ps.ctx.kind === mode)) return {kind: 'puzzle', S: ps.S, viewer: ps.P.viewer, lines: ps.log, code: ps.P.code};
  return null;
}
function updateFab(){
  const fab = $('fab'), src = historySource();
  fab.hidden = !src || !src.lines.length || !!activeTL();
  const coach = $('coach'), open = (coach.classList.contains('open') || coach.classList.contains('tlmode')) && innerWidth < 900;
  fab.style.bottom = open ? `${coach.offsetHeight + 14}px` : '';
}
function openHistory(){
  const src = historySource(); if (!src) return;
  const hz = humanizer(src.viewer), v = H.getPlayerView(src.S, src.viewer);
  const bySuit = v.suits.map(s => [s, v.discardPile.filter(d => d.suit === s).map(d => d.rank).sort()]).filter(([, r]) => r.length);
  const youRe = new RegExp(`\\bP${src.viewer}\\b`);
  const lines = activeTL() ? src.lines : (src.kind === 'game' ? gameLog().map((l, i) => `${i + 1}. ${l}`) : src.lines);
  $('pop').innerHTML = `<div class="popcard" role="document">
      <div class="pophead"><h2 id="popTitle">All moves</h2><button class="x" data-pop="close" aria-label="Close">×</button></div>
      ${src.code ? `<p class="pid">Puzzle ${codeChip(src.code)}</p>` : ''}
      <p class="muted">Tap a move to jump there.</p>
      <ol class="log hist">${lines.map((l, i) => `<li class="${youRe.test(l) ? 'you' : ''}"><button class="tlmove ${src.current === i + 1 ? 'cur' : ''}" data-hk="${i + 1}">${hz(l)}</button></li>`).join('')}</ol>
      <h2 style="margin-top:14px;font-size:18px">Discard pile <span class="muted" style="font-weight:500">${v.discardPile.length}</span></h2>
      ${bySuit.length ? `<div class="discs">${bySuit.map(([s, ranks]) => `<div><span class="disc-ic" style="background:${TINT[s]}">${icon(s)}</span><b>${esc(s)}</b> ${ranks.join(' ')}</div>`).join('')}</div>` : '<p class="muted">Nothing discarded yet.</p>'}
    </div>`;
  lastFocus = document.activeElement;
  $('pop').hidden = false; document.body.classList.add('popped');
  const list = $('pop').querySelector('.hist'), cur = list.querySelector('.cur');
  list.scrollTop = cur ? cur.parentElement.offsetTop - list.clientHeight / 2 : list.scrollHeight;
  $('pop').querySelector('.x').focus();
  wireCopy($('pop'));
  $('pop').querySelector('[data-pop]').onclick = closeHistory;
  $('pop').querySelectorAll('[data-hk]').forEach(b => b.onclick = () => {
    closeHistory();
    if (!activeTL()) { if (mode === 'play') openGameTimeline(); else openTimeline(+b.dataset.hk, false); }
    timelineControl('seek', +b.dataset.hk);
  });
}
function closeHistory(){
  if ($('pop').hidden) return;
  $('pop').hidden = true; document.body.classList.remove('popped');
  lastFocus?.focus?.();
}

/** Draws whichever timeline is open: a focus view with the pinned bar on phones, the coach panel elsewhere. */
function renderTimeline(head = ''){
  const c = $('coach');
  if (phone()) {
    sheet(false); c.classList.add('tlmode'); document.body.classList.add('tlview');
    timelineStage(); timelineBar();
    if (scrollY) scrollTo({top: 0});
    return;
  }
  sheet(true);
  timelineStage(); timelineCoach(head);
  if (activeTL().kind === 'puzzle') wirePid();
}

function renderPuzzle(){
  const {P, S, result, sel, ctx} = ps;
  const hz = humanizer(P.viewer);
  const head = (ctx.kind === 'learn' ? `<p class="muted">${esc(lesson.L.title)} · practice ${ps.idx + 1} of ${ps.list.length}</p>`
    : ctx.kind === 'daily' ? `<p class="muted">Daily 10 · puzzle ${ps.idx + 1}</p>${dailyDots()}` : '') + pidHTML(P);
  const c = $('coach');

  if (ps.tl && !atPuzzle()) return renderTimeline(head);
  $('stage').innerHTML = tableHTML(S, P.viewer, {marks: marksFor(), canAct: !result, badge: result ? CAT[P.category] : 'Your move', minds: ps.minds ? mindsOf(S, P.viewer, !result) : null});
  wireTable(t => { if (!ps.result) { ps.sel = {type:'clue', target:t, clue:null}; ps.report = null; sheetMin = false; render(); } },
            o => { if (!ps.result) { ps.sel = {type:'card', order:o}; ps.report = null; sheetMin = false; render(); } });
  sheet(!!(result || ps.report));
  if (!sel || result || ps.report) removePop();

  if (ps.report) {
    c.innerHTML = `${head}${reportHTML(ps.report)}`;
    wireReport(); wirePid();
    return;
  }
  if (result) {
    const yours = result.chosen, verdict = result.verdict;
    const best = P.answers.map(a => P.ranking.find(m => H.actionKey(m.action) === H.actionKey(a)));
    const others = P.ranking.filter(m => !P.answers.some(a => H.actionKey(a) === H.actionKey(m.action)) && H.actionKey(m.action) !== H.actionKey(yours.action) && m.kind !== 'fill-in-clue').slice(0, 3);
    const nextLabel = ctx.kind === 'learn' ? (ps.idx + 1 < ps.list.length ? 'Next practice' : 'Finish lesson') : ctx.kind === 'daily' ? (ps.idx + 1 < ps.list.length ? 'Next puzzle' : 'See results') : 'Next unsolved';
    // Compact on phones: the verdict and the key move up top, extras folded away, and the
    // buttons pinned to the bottom of the sheet so they're always in reach.
    const [main, ...alsoRight] = best;
    const rate = ps.rated
      ? (d => `<span class="rate"><b>${ps.rated.after}</b> <span class="${d > 0 ? 'up' : d < 0 ? 'down' : ''}">${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d)}</span></span>`)(ps.rated.delta)
      : `<span class="muted">${P.retired ? 'not rated' : 'already attempted'}</span>`;
    const tags = tagsOf(P);
    c.innerHTML = `${head}
      <div class="vrow"><span class="verdict v-${result.also ? 'good' : verdict}">${result.also ? 'Also good' : VERDICT[verdict]}</span>${ps.rated && verdict === 'correct' && prog.run.cur >= 2 ? `<span class="streak" title="First tries right in a row">🔥 ${prog.run.cur} in a row</span>` : ''}<span class="vmeta">${esc(CAT[P.category])} · ${P.difficulty}/5 · ${rate}</span></div>
      ${tags.length ? `<p class="tagrow">${tags.map(g => `<a class="tagchip" href="#guide-${g.id}">${esc(g.name)}</a>`).join('')}</p>` : ''}
      ${reviewStripHTML(P)}
      ${result.also ? `<div class="move best"><b>You: ${hz(H.describeAction(S, yours.action))}</b>Played out over the next rounds, your move does as well as the rules’ pick, so it counts as right.<br>${hz(yours.reason)}${ruleChips(yours)}</div>` : ''}
      ${main ? `<div class="move ${result.also ? '' : 'best'}"><b>${result.also ? 'The rules’ pick: ' : verdict === 'correct' && H.actionKey(main.action) === H.actionKey(yours.action) ? 'Your move: ' : 'Best: '}${hz(H.describeAction(S, main.action))}</b>${hz(main.reason)}${ruleChips(main)}</div>` : ''}
      ${verdict === 'correct' ? '' : `<div class="move yours"><b>You: ${hz(H.describeAction(S, yours.action))}</b>${hz(yours.reason)}${ruleChips(yours)}</div>`}
      ${whatIfHTML(verdict === 'correct' && !result.also)}
      ${deepHTML()}
      <p class="muted"><button class="link" data-x="minds" aria-pressed="${!!ps.minds}">${ps.minds ? 'Hide what each player thinks' : 'Show what each player thinks'}</button></p>
      ${notesBoxHTML(P)}
      <details class="more"><summary>More: what happened, other moves</summary>
        <p class="muted">What happened in the game: ${hz(P.verified)}${/[.!?]$/.test(P.verified) ? '' : '.'}</p>
        ${alsoRight.map(m => `<div class="move best"><b>Also right: ${hz(H.describeAction(S, m.action))}</b>${hz(m.reason)}${ruleChips(m)}</div>`).join('')}
        ${others.length ? `<p class="muted" style="margin-top:10px"><b>Why not the others</b></p>${others.map(m => `<div class="move"><b>${hz(H.describeAction(S, m.action))}</b>${hz(m.reason)}${ruleChips(m)}</div>`).join('')}` : ''}
      </details>
      <div class="go actbar">
        <button data-x="next">${nextLabel}</button>
        <button class="alt" data-x="again">Try again</button>
      </div>`;
    c.querySelectorAll('[data-x]').forEach(b => b.onclick = () => resultAction(b.dataset.x));
    wireNoteBtns(c);
    wirePid(); wireNotes(P);
    return;
  }
  if (sel) requestAnimationFrame(() => { if (ps?.sel === sel && !ps.result) showPop(S, P.viewer, sel, a => a ? (removePop(), answer(a)) : (ps.sel = null, removePop(), render()), render); });
  const lessonRule = ctx.kind === 'learn' ? `<details><summary>The rule</summary><ul>${lesson.L.rule.map(r => `<li>${esc(r)}</li>`).join('')}</ul></details>` : '';
  c.innerHTML = `${head}<h2>What’s your move?</h2>
    <p class="muted">Tap one of your cards to play or discard it, or tap a teammate’s hand to give a clue.</p>
    <p class="muted">${P.mine ? 'Your own position, from a game against the bots. Graded by today’s rules · not rated' : P.retired ? 'Retired puzzle: the moves so far were played by an older version of the bots, so they may include mistakes it no longer makes. Your move is graded by today’s rules · not rated' : `Puzzle rating ${ratingOf(P).r}${prog.done[P.id] === undefined ? ` · you’re ${prog.rating.r}` : ' · already attempted, so not rated'}`}</p>
    ${P.actions.length ? histStripHTML() : '<p class="muted">The first move of the game: no history yet.</p>'}
    <p class="muted inl"><button class="link" data-x="minds" aria-pressed="${!!ps.minds}">${ps.minds ? 'Hide what teammates think' : 'Show what teammates think'}</button>${P.actions.length ? `<button class="link" data-h="why">${tlPrefs.why ? 'Hide' : 'Show'} why moves were made</button>` : ''}</p>
    ${lessonRule}${contextHTML(S, P.viewer, ps.log, true, true)}${notesBoxHTML(P)}`;
  c.querySelectorAll('[data-x]').forEach(b => b.onclick = () => resultAction(b.dataset.x));
  const w = c.querySelector('[data-h="why"]'); if (w) w.onclick = () => { setTlPref('why'); render(); };
  wireStrip(c); wireNoteBtns(c);
  wirePid(); wireNotes(P);
}

function answer(action){
  if (ps.tl?.timer) clearInterval(ps.tl.timer);
  ps.tl = null;
  ps.result = H.checkAnswer(ps.P, action); ps.sel = null; ps.report = null; ps.whatif = null; ps.deep = null; sheetMin = false;
  // Partial credit: played out ahead of time, this move does as well as the answer. It counts as right.
  if (ps.result.verdict !== 'correct' && ps.P.alsoGood?.includes(H.actionKey(action))) ps.result = {...ps.result, verdict: 'correct', also: true};
  ps.rated = record(ps.P, ps.result.verdict);
  recordTry(ps.P, ps.S, action, ps.result.also ? 'also good' : ps.result.verdict);
  if (ps.ctx.kind === 'daily' && prog.daily) { prog.daily.res[ps.P.id] ??= ps.result.verdict; finishDailyIfDone(); saveProgress(); }
  render();
  if (innerWidth < 900) {
    $('coach').scrollTop = 0;
    const el = document.querySelector('.card.mine, .card.ans');
    if (el) scrollTo({top: el.getBoundingClientRect().top + scrollY - innerHeight * 0.14, behavior: 'smooth'});
  }
}
/** After answering: the way back into the game's history, right under the verdict. */
function reviewStripHTML(P){
  const n = P.actions.length, total = n + (P.future?.length ?? 0);
  if (!total) return '';
  return `<div class="hstrip review">
      <button class="ib big" data-x="back" aria-label="Step back from the puzzle position" ${n ? '' : 'disabled'}>‹</button>
      <button class="htext" data-x="timeline"><small>${n} moves before · ${total - n} from your answer</small><b>Review the game</b></button>
      <button class="ib" data-x="watch" aria-label="Watch the answer play out" title="Watch the answer play out">▶</button>${noteBtn('Note on this puzzle (N)')}
    </div>`;
}
function resultAction(x){
  if (x === 'back') openTimeline(Math.max(0, ps.P.actions.length - 1), false);
  if (x === 'again') { ps.result = null; ps.sel = null; ps.report = null; ps.rated = null; ps.tl = null; ps.whatif = null; ps.deep = null; ps.minds = false; render(); }
  if (x === 'whatif') runWhatIf();
  if (x === 'deep') runDeep();
  if (x === 'wbest' || x === 'wmine') openWhatIf(x === 'wbest' ? 'best' : 'mine');
  if (x === 'minds') { ps.minds = !ps.minds; render(); }
  if (x === 'watch') openTimeline(ps.P.actions.length, true);
  // At the puzzle position: › shows your answer and what followed, ‹ the moves before.
  if (x === 'timeline') openTimeline(ps.P.actions.length, false);
  if (x === 'next') {
    if (ps.ctx.kind === 'learn' && ps.idx + 1 >= ps.list.length) { lesson.intro = 'done'; ps = null; return render(); }
    if (ps.ctx.kind === 'daily' && ps.idx + 1 >= ps.list.length) { ps = null; return render(); }
    if (ps.ctx.kind === 'browse') {
      // Next one you haven't solved, in list order (or simply the next one if all are solved).
      const L = ps.list, k = Array.from({length: L.length - 1}, (_, j) => (ps.idx + 1 + j) % L.length).find(i => prog.done[L[i].id] !== 'correct');
      return openPuzzle(L, k ?? ps.idx + 1, ps.ctx);
    }
    openPuzzle(ps.list, ps.idx + 1, ps.ctx);
  }
}
// ------------------------------------------------------------------ what happens if
// Plays your move and the answer forward in this very deal, the bots following the rules for
// two rounds, so you can compare and watch both. One deal, so it's an illustration, not a proof.
function whatIfHTML(correct){
  const w = ps.whatif, hz = humanizer(ps.P.viewer);
  if (!w) return correct ? '' : `<div class="whatif"><button class="alt" data-x="whatif">What happens if I play my move?</button></div>`;
  if (w.busy !== undefined) return `<div class="whatif"><p class="muted">Playing both moves forward in this deal… ${esc(w.busy)}</p></div>`;
  const line = (label, r) => `<li><b>${label}</b> ${r.points >= 0 ? '+' : '−'}${Math.abs(r.points)} point${Math.abs(r.points) === 1 ? '' : 's'}, ${r.strikes} strike${r.strikes === 1 ? '' : 's'}${r.end !== 'ongoing' ? ` · game over (${r.end})` : ''}</li>`;
  const diff = w.best.points - w.mine.points + (w.mine.strikes - w.best.strikes);
  const verdict = diff > 0 ? 'The answer comes out ahead here.' : diff < 0 ? 'In this deal your move comes out ahead; across other deals the answer is safer.' : 'Level over these turns. The cost of a wasted clue or a lost card often shows up later in the game.';
  return `<div class="whatif"><p class="muted">In this deal, over the next ${w.turns} turns with the bots playing by the rules:</p>
    <ul>${line('Answer:', w.best)}${line('Yours:', w.mine)}</ul><p class="muted">${hz(verdict)}</p>
    <div class="go"><button class="alt" data-x="wbest">Watch the answer</button><button class="alt" data-x="wmine">Watch yours</button></div></div>`;
}
async function runWhatIf(){
  const P = ps.P, S = ps.S, turns = 2 * S.config.numPlayers;
  const play = async (first, tag) => {
    let g = H.applyAction(S, first); const moves = [first];
    for (let k = 1; k < turns && g.status === 'ongoing'; k++) {
      if (ps?.P !== P) return null;
      ps.whatif = {busy: `${tag} ${k}/${turns}`}; render();
      await new Promise(r => setTimeout(r, 0));
      const a = H.recommend(g)[0].action; moves.push(a); g = H.applyAction(g, a);
    }
    return {moves, points: H.score(g) - H.score(S), strikes: g.strikes - S.strikes, end: g.status};
  };
  ps.whatif = {busy: ''}; render();
  const best = await play(P.answers[0], 'answer');
  const mine = best && await play(ps.result.chosen.action, 'yours');
  if (!mine || ps?.P !== P) return;
  ps.whatif = {best, mine, turns}; render();
}
function openWhatIf(which){
  const P = ps.P, r = ps.whatif[which];
  ps.tl = buildTL(P.setup, [...P.actions, ...r.moves], {kind: 'puzzle', start: P.actions.length, viewer: P.viewer, reveal: true, verified: null,
    firstLabel: which === 'best' ? 'the answer' : 'your move',
    endNote: `${which === 'best' ? 'answer' : 'your move'}: ${r.points >= 0 ? '+' : '−'}${Math.abs(r.points)} points, ${r.strikes} strikes`});
  ps.tl.k = ps.tl.start;
  render();
  timelineControl('auto');
}

// ------------------------------------------------------------------ deep coach
// Lookahead: the top moves, the answer and yours, each played forward in the same dozen guessed
// deals (your own hand and the deck re-dealt from what you know), the bots following the rules.
function deepHTML(){
  const d = ps.deep, hz = humanizer(ps.P.viewer);
  if (!d) return `<div class="whatif"><button class="alt" data-x="deep">Deep coach: look further ahead</button></div>`;
  if (d.busy !== undefined) return `<div class="whatif"><p class="muted">Playing the top moves forward in ${d.samples} guessed deals… ${d.busy}%</p><div class="deepbar"><i style="width:${d.busy}%"></i></div></div>`;
  const ans = new Set(ps.P.answers.map(H.actionKey)), mine = H.actionKey(ps.result.chosen.action);
  const top = d.lines[0].value;
  const row = l => {
    const k = H.actionKey(l.action), gap = top - l.value;
    const tags = [ans.has(k) ? 'answer' : '', k === mine ? 'you' : ''].filter(Boolean).map(t => `<span class="dtag">${t}</span>`).join('');
    const risk = l.outs > 0 ? `, ${Math.round(l.outs * 100)}% strike out` : l.strikes >= 0.05 ? `, ${l.strikes.toFixed(1)} strikes` : '';
    return `<li class="${gap < 0.5 ? 'dtop' : ''}"><b>${hz(H.describeAction(ps.S, l.action))}</b>${tags}<br><span class="muted">${gap < 0.05 ? 'best' : gap < 0.5 ? 'about even' : `−${gap.toFixed(1)}`} · +${l.points.toFixed(1)} points${risk}</span></li>`;
  };
  const ansLine = d.lines.find(l => ans.has(H.actionKey(l.action)));
  const gap = ansLine ? top - ansLine.value : 0;
  const note = !ansLine ? '' : gap < 0.5 ? 'Looking ahead agrees with the rules here.'
    : 'Looking ahead prefers another move here. The rules’ answer is what your table expects, so it stays the answer; this is worth a look, not a correction.';
  return `<div class="whatif"><p class="muted">Each move played forward ${d.depth} turns in the same ${d.samples} guessed deals, with your own cards and the deck re-dealt from what you know:</p>
    <ol class="deep">${d.lines.map(row).join('')}</ol><p class="muted">${hz(note)}</p></div>`;
}
async function runDeep(){
  const P = ps.P, S = ps.S, samples = 12, depth = 2 * S.config.numPlayers;
  const it = H.deepCoach(S, [...P.answers, ps.result.chosen.action], {samples});
  ps.deep = {busy: 0, samples}; render();
  let r = it.next(), last = 0;
  while (!r.done) {
    if (ps?.P !== P || !ps.deep) return;
    const pct = 5 * Math.floor(20 * r.value.done / r.value.total);
    if (pct !== last) { last = pct; ps.deep = {busy: pct, samples}; render(); await new Promise(res => setTimeout(res, 0)); }
    r = it.next();
  }
  if (ps?.P !== P || !ps.deep) return;
  ps.deep = {lines: r.value, samples, depth}; render();
}

// ------------------------------------------------------------------ minds
// What each seat believes about its own cards, by the bots' reads: up to three candidates, or
// "?" when the clues haven't narrowed it. A read that misses the real card is marked.
function mindsOf(S, viewer, hideOwn = false){
  const out = new Map();
  for (let p = 0; p < S.config.numPlayers; p++) {
    if (hideOwn && p === viewer) continue;
    const notes = H.analyzeGame(S, p);
    for (const o of S.hands[p]) {
      const all = H.cardCandidates(S, o, p, notes).sort((a, b) => b.weight - a.weight);
      const useful = all.filter(c => !H.isTrash(S, c.id));
      const list = useful.length ? useful : all;
      const html = !useful.length ? '<span class="mt">trash</span>'
        : list.length > 4 && !S.knowledge[o].clued ? '<span class="mq">?</span>'
        : list.slice(0, 3).map(c => `<span class="mc" style="--c:${c.id.suit === 'rainbow' ? RAINBOW_BG : HEX[c.id.suit]}">${c.id.rank}</span>`).join('') + (list.length > 3 ? `<span class="mq">+${list.length - 3}</span>` : '');
      const real = S.cards[o];
      const wrong = p !== viewer && list.length <= 4 && !all.some(c => c.id.suit === real.suit && c.id.rank === real.rank);
      out.set(o, {html, wrong, label: `P${p} thinks: ${list.slice(0, 3).map(c => H.cardName(c.id)).join(' or ') || 'trash'}`});
    }
  }
  return out;
}

function reportHTML(r){
  if (r.status) return `<h2>Thanks</h2><p class="muted">${esc(r.status)}</p><div class="go">${r.copy ? '<button class="alt" data-rep="copy">Copy reports</button>' : ''}<button data-rep="done">Back to the puzzle</button></div>`;
  return `<h2>Report a problem</h2><p class="muted">Your report includes the puzzle code${ps.result ? ' and the move you chose' : ''}.</p><label for="reportNote"><b>What looks wrong?</b></label>
    <textarea id="reportNote" placeholder="For example: at our table this would be a save, not a play clue."></textarea>
    <div class="go"><button data-rep="send">Send report</button><button class="alt" data-rep="cancel">Cancel</button></div>`;
}
function wireReport(){
  $('coach').querySelectorAll('[data-rep]').forEach(b => b.onclick = async () => {
    const what = b.dataset.rep;
    if (what === 'cancel' || what === 'done') { ps.report = null; return render(); }
    if (what === 'copy') { try { await navigator.clipboard.writeText(JSON.stringify(ps.report.copy, null, 1)); b.textContent = 'Copied'; } catch { b.textContent = 'Copy failed'; } return; }
    const note = $('reportNote').value.trim();
    b.disabled = true;
    const res = await sendReport(ps.P, ps.result?.chosen ?? null, note);
    ps.report = res.saved === 'cloud'
      ? {status: backend.kind === 'claude' ? 'Saved. Ask Claude to review your WaterRest reports and it can read them.' : 'Saved to the WaterRest database.'}
      : {status: 'Saved on this device. Copy your reports to send them to Claude.', copy: res.all};
    render();
  });
}

// ------------------------------------------------------------------ Learn
function lessonPuzzles(L){
  return all.filter(L.pick).sort((a, b) => a.difficulty - b.difficulty || (a.id < b.id ? -1 : 1)).slice(0, 3);
}
function lessonScore(L){
  const ps3 = lessonPuzzles(L);
  return {n: ps3.length, ok: ps3.filter(p => prog.done[p.id] === 'correct').length};
}
function renderLearn(){
  sheet(false);
  if (!lesson) {
    $('stage').innerHTML = `<h2>Learn the table’s conventions</h2>
      <details class="rules" open><summary><b>The six rules</b> <span class="muted">everything else follows from these</span></summary>
        <ol>${RULES.map(([t, d]) => `<li><b>${esc(t)}.</b> <span>${esc(d)}</span></li>`).join('')}</ol></details>
      <p class="muted">Eight short lessons, each with the rule and three practice puzzles from real games.</p>
      <div class="list">${LESSONS.map((L, i) => { const s = lessonScore(L); return `<button class="lesson" data-l="${i}">
        <span class="ic" style="background:${TINT[L.icon]}">${icon(L.icon)}</span>
        <span><b>${i + 1}. ${esc(L.title)}</b><span>${esc(L.blurb)}</span></span>
        <span class="mark ${s.ok >= 2 ? 'done' : ''}">${s.ok >= 2 ? '✓ ' : ''}${s.ok}/${s.n}</span></button>`; }).join('')}</div>
      <h2 id="guide" style="margin-top:22px">Our conventions</h2>
      <p class="muted">The table’s own conventions, as the bots play them. Each one links to puzzles where the answer uses it.</p>
      <div class="guide">${GUIDE.map(g => { const n = g.test ? all.filter(g.test).length : 0; return `<details id="guide-${g.id}" ${guideOpen === g.id ? 'open' : ''}><summary><b>${esc(g.name)}</b>${n ? ` <span class="muted">${n} puzzle${n === 1 ? '' : 's'}</span>` : ''}</summary>
        <ul>${g.text.map(t => `<li>${esc(t)}</li>`).join('')}</ul>${n ? `<div class="go"><button class="alt" data-drill="${g.id}">Practise ${esc(g.name.toLowerCase())}</button></div>` : ''}</details>`; }).join('')}</div>`;
    $('stage').querySelectorAll('[data-l]').forEach(b => b.onclick = () => { lesson = {L: LESSONS[+b.dataset.l], intro: 'rule'}; render(); scrollTo({top:0}); });
    $('stage').querySelectorAll('[data-drill]').forEach(b => b.onclick = () => { filter = `tag:${b.dataset.drill}`; location.hash = '#puzzles'; });
    if (guideOpen && !guideScrolled) { const el = $(`guide-${guideOpen}`); guideScrolled = true; if (el) requestAnimationFrame(() => el.scrollIntoView({block: 'start'})); }
    $('coach').innerHTML = `<h2>How it works</h2><p class="muted">Read the rule, then solve the three puzzles. Two out of three marks the lesson done. Every puzzle is a real position from a convention game, so you can watch how the answer played out.</p>`;
    return;
  }
  const L = lesson.L, s = lessonScore(L);
  $('stage').innerHTML = `<p class="muted"><button class="link" data-back>All lessons</button></p>
    <div style="display:flex;align-items:center;gap:12px"><span class="lesson ic" style="display:grid;place-items:center;width:56px;height:56px;border-radius:14px;background:${TINT[L.icon]}">${icon(L.icon)}</span><h2>${esc(L.title)}</h2></div>
    <ul>${L.rule.map(r => `<li style="margin:8px 0">${esc(r)}</li>`).join('')}</ul>
    ${lesson.intro === 'done' ? `<p><b>${s.ok >= 2 ? 'Lesson done.' : 'Nearly there.'}</b> You got ${s.ok} of ${s.n} right.</p>` : ''}
    <div class="go"><button data-start>${lesson.intro === 'done' ? 'Practise again' : 'Start practice'}</button>${lesson.intro === 'done' && LESSONS.indexOf(L) + 1 < LESSONS.length ? '<button class="alt" data-nextl>Next lesson</button>' : ''}</div>`;
  $('stage').querySelector('[data-back]').onclick = () => { lesson = null; render(); };
  $('stage').querySelector('[data-start]').onclick = () => openPuzzle(lessonPuzzles(L), 0, {kind:'learn'});
  const nl = $('stage').querySelector('[data-nextl]');
  if (nl) nl.onclick = () => { lesson = {L: LESSONS[LESSONS.indexOf(L) + 1], intro: 'rule'}; render(); };
  $('coach').innerHTML = `<h2>${esc(L.title)}</h2><p class="muted">${esc(L.blurb)}</p><p class="muted">Practice puzzles: ${s.ok} of ${s.n} solved.</p>`;
}

// ------------------------------------------------------------------ Daily 10
function buildDaily(){
  const date = today();
  if (prog.daily?.date === date) return prog.daily;
  // Each browser gets its own mix (a random id kept with your progress); same set all day.
  let lid = null; try { lid = localStorage.getItem('waterrest-lid') || (localStorage.setItem('waterrest-lid', Math.random().toString(36).slice(2)), localStorage.getItem('waterrest-lid')); } catch {}
  const rand = seeded(hashStr(date + (lid || 'local')));
  const pool = all.filter(p => prog.done[p.id] !== 'correct');
  const src = pool.length >= 10 ? pool : all;
  // Lean toward weak categories and toward puzzles near your rating.
  const near = p => Math.exp(-(((ratingOf(p).r - prog.rating.r) / 250) ** 2));
  const weight = p => (1 + 3 * (1 - accuracy(p.category))) * (0.15 + near(p));
  const picked = [], taken = new Set();
  while (picked.length < 10 && taken.size < src.length) {
    const total = src.reduce((n, p) => n + (taken.has(p.id) ? 0 : weight(p)), 0);
    let x = rand() * total;
    for (const p of src) { if (taken.has(p.id)) continue; x -= weight(p); if (x <= 0) { picked.push(p.id); taken.add(p.id); break; } }
  }
  prog.daily = {date, ids: picked, res: {}, finished: false};
  saveProgress();
  return prog.daily;
}
function dailyDots(){
  const d = prog.daily; if (!d) return '';
  return `<div class="dots" aria-label="Daily progress">${d.ids.map((id, i) => `<i class="${d.res[id] || ''} ${ps && ps.idx === i ? 'now' : ''}"></i>`).join('')}</div>`;
}
function finishDailyIfDone(){
  const d = prog.daily;
  if (!d || d.finished || Object.keys(d.res).length < d.ids.length) return;
  d.finished = true;
  const y = new Date(); y.setDate(y.getDate() - 1);
  const yesterday = `${y.getFullYear()}-${String(y.getMonth()+1).padStart(2,'0')}-${String(y.getDate()).padStart(2,'0')}`;
  const count = prog.streak?.last === yesterday ? (prog.streak.count || 0) + 1 : 1;
  prog.streak = {last: d.date, count, best: Math.max(prog.streak?.best || 0, count)};
  if (d.ids.every(id => d.res[id] === 'correct')) prog.feats.perfectDaily = true;
  checkBadges();
}
function renderDaily(){
  sheet(false);
  const d = buildDaily();
  const list = d.ids.map(id => all.find(p => p.id === id)).filter(Boolean);
  const answered = list.filter(p => d.res[p.id]).length, right = list.filter(p => d.res[p.id] === 'correct').length;
  const weak = STAT_CATS.filter(c => prog.stats[c]?.t >= 3).sort((a, b) => accuracy(a) - accuracy(b))[0];
  $('stage').innerHTML = `<h2>Daily 10</h2>
    <p class="muted">${esc(d.date)} · a fresh set each day, weighted toward what you miss most.</p>
    ${dailyDots()}
    <div class="kpis"><div><span class="big">${answered}/10</span><small>answered</small></div><div><span class="big">${right}</span><small>correct</small></div><div><span class="big">${prog.streak?.count || 0}</span><small>day streak</small></div></div>
    <div class="go"><button data-go>${answered === 0 ? 'Start' : answered < list.length ? 'Continue' : 'Review'}</button></div>`;
  $('stage').querySelector('[data-go]').onclick = () => {
    const first = list.findIndex(p => !d.res[p.id]);
    openPuzzle(list, first < 0 ? 0 : first, {kind:'daily'});
  };
  $('coach').innerHTML = `<h2>${answered === list.length ? 'Done for today' : 'Today’s set'}</h2>
    <p class="muted">${weak ? `Your weakest spot right now: ${esc(CAT[weak].toLowerCase())}s, so you’ll see more of those.` : 'Answer a few more puzzles and the set will start leaning toward your weak spots.'}</p>`;
}

// ------------------------------------------------------------------ Badges
// Each check returns how far along you are: {have, need}. A badge is earned once have >= need, and stays earned.
const peakRating = () => Math.max(H.START_RATING, ...(prog.rating.hist || []).map(([, r]) => r), prog.rating.r);
const mastery = (...cats) => {
  const t = cats.reduce((n, c) => n + (prog.stats[c]?.t || 0), 0), c = cats.reduce((n, k) => n + (prog.stats[k]?.c || 0), 0);
  // Needs 10 first tries; progress shows correct answers toward 80% of what you've tried (at least 10).
  return {have: t >= 10 && c / t >= 0.8 ? 1 : 0, need: 1, text: t ? `${Math.round(100 * c / t)}% over ${t} tries · need 80% over 10+` : 'not tried yet'};
};
const count = (have, need, unit) => ({have, need, text: `${Math.min(have, need)} of ${need}${unit ? ' ' + unit : ''}`});
// Ratings start at 1200, so progress toward a rating badge is measured from there.
const ratingGoal = need => { const peak = peakRating(), from = H.START_RATING;
  return {have: Math.max(0, peak - from), need: need - from, text: `peak ${peak} of ${need}`}; };
const BADGES = [
  {id:'first', name:'First ripple', icon:'blue', tier:'bronze', desc:'Solve your first puzzle.', check: () => count(solvedCount(), 1)},
  {id:'solve25', name:'School of fish', icon:'blue', tier:'silver', desc:'Solve 25 puzzles.', check: () => count(solvedCount(), 25)},
  {id:'solve100', name:'Shoal', icon:'blue', tier:'gold', desc:'Solve 100 puzzles.', check: () => count(solvedCount(), 100)},
  {id:'solveAll', name:'Whole ocean', icon:'rainbow', tier:'rainbow', desc:'Solve every puzzle in the set.', check: () => count(solvedCount(), all.length)},
  {id:'r1300', name:'Tide pool', icon:'green', tier:'bronze', desc:'Reach a 1300 rating.', check: () => ratingGoal(1300)},
  {id:'r1500', name:'Lagoon', icon:'green', tier:'silver', desc:'Reach a 1500 rating.', check: () => ratingGoal(1500)},
  {id:'r1700', name:'Reef', icon:'green', tier:'gold', desc:'Reach a 1700 rating.', check: () => ratingGoal(1700)},
  {id:'r1900', name:'Deep sea', icon:'rainbow', tier:'rainbow', desc:'Reach a 1900 rating.', check: () => ratingGoal(1900)},
  {id:'run10', name:'Hot streak', icon:'red', tier:'silver', desc:'Get 10 first tries right in a row.', check: () => count(prog.run.best, 10, 'in a row')},
  {id:'bigFish', name:'Big fish', icon:'blue', tier:'gold', desc:'Solve, first try, a puzzle rated 300+ above you.', check: () => count(prog.feats.bigFish ? 1 : 0, 1)},
  {id:'streak3', name:'Three nights’ rest', icon:'yellow', tier:'bronze', desc:'Finish the Daily 10 three days running.', check: () => count(prog.streak.best || 0, 3, 'days')},
  {id:'streak7', name:'Week of calm', icon:'yellow', tier:'silver', desc:'Finish the Daily 10 seven days running.', check: () => count(prog.streak.best || 0, 7, 'days')},
  {id:'streak28', name:'Moon cycle', icon:'yellow', tier:'gold', desc:'Finish the Daily 10 28 days running.', check: () => count(prog.streak.best || 0, 28, 'days')},
  {id:'perfectDaily', name:'Perfect ten', icon:'yellow', tier:'gold', desc:'Get all ten Daily puzzles right.', check: () => count(prog.feats.perfectDaily ? 1 : 0, 1)},
  {id:'mSave', name:'Safe harbour', icon:'red', tier:'silver', desc:'80% first-try accuracy on saves (10+ tries).', check: () => mastery('save')},
  {id:'mPlay', name:'Playmaker', icon:'purple', tier:'silver', desc:'80% first-try accuracy on play clues (10+ tries).', check: () => mastery('play-clue')},
  {id:'mBridge', name:'Bridge builder', icon:'green', tier:'gold', desc:'80% first-try accuracy on bridges and bluffs (10+ tries).', check: () => mastery('bridge')},
  {id:'mBluff', name:'Bluff caller', icon:'purple', tier:'gold', desc:'80% first-try accuracy giving bluffs (10+ tries).', check: () => mastery('bluff-clue')},
  {id:'mDiscard', name:'Tidy shell', icon:'red', tier:'bronze', desc:'80% first-try accuracy on discards (10+ tries).', check: () => mastery('discard-chop', 'discard-trash')},
  {id:'graduate', name:'Graduate', icon:'purple', tier:'gold', desc:'Finish all eight lessons.', check: () => count(LESSONS.filter(L => lessonScore(L).ok >= 2).length, LESSONS.length, 'lessons')},
  {id:'game1', name:'First show', icon:'yellow', tier:'bronze', desc:'Finish a game against the bots.', check: () => count(prog.games.played, 1, 'game')},
  {id:'game25', name:'Full show', icon:'red', tier:'gold', desc:'Score a perfect 25 against the bots.', check: () => count(prog.games.perfect, 1)},
  {id:'game30', name:'Rainbow reef', icon:'rainbow', tier:'rainbow', desc:'Score a perfect 30 in a rainbow game.', check: () => count(prog.games.rainbowPerfect, 1)},
];
const TIER = {bronze:'#d08a4e', silver:'#cfdbe3', gold:'#f2c14b', rainbow:'url(#gbadge)'};
function medal(b, earned){
  return `<svg viewBox="0 0 64 64" class="medal ${earned ? '' : 'locked'}" aria-hidden="true">
    <defs><linearGradient id="gbadge" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff8a8a"/><stop offset=".3" stop-color="#ffd36b"/><stop offset=".55" stop-color="#6fd69a"/><stop offset=".8" stop-color="#7aa8ff"/><stop offset="1" stop-color="#c38bff"/></linearGradient></defs>
    <circle cx="32" cy="32" r="30" fill="${TIER[b.tier]}"/><circle cx="32" cy="32" r="24" fill="${TINT[b.icon] && b.icon !== 'rainbow' ? TINT[b.icon] : '#ecdcff'}"/>
    <path d="M10 40q5.5-3 11 0t11 0t11 0t11 0" stroke="#7fb6c9" stroke-width="1.6" fill="none" opacity=".7"/>
    <use href="#a-${b.icon}-${b.id.length % 3}" x="14" y="12" width="36" height="36"/></svg>`;
}
let toastTimer = null;
function toast(html){
  let t = $('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.innerHTML = html; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 4200);
}
/** Awards any newly earned badges. Quiet when catching up after loading saved progress. */
function checkBadges(quiet){
  if (!all.length) return;
  const fresh = BADGES.filter(b => !prog.badges[b.id] && b.check().have >= b.check().need);
  for (const b of fresh) prog.badges[b.id] = Date.now();
  if (fresh.length && !quiet) {
    toast(`${medal(fresh[0], true)}<span><b>Badge earned: ${esc(fresh[0].name)}</b>${esc(fresh[0].desc)}${fresh.length > 1 ? ` <small>and ${fresh.length - 1} more</small>` : ''}</span>`);
    backend.savePlayer({rating: prog.rating.r, n: prog.rating.n, solved: solvedCount(), badges: Object.keys(prog.badges).length}).catch(() => {});
  }
  if (fresh.length) saveProgress();
}
function badgesHTML(){
  const earned = BADGES.filter(b => prog.badges[b.id]).length;
  const date = t => new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
  return `<h2 style="margin-top:22px">Badges <span class="muted" style="font-size:16px;font-weight:500">${earned} of ${BADGES.length}</span></h2>
    <div class="badges">${BADGES.map(b => {
      const got = prog.badges[b.id], c = b.check();
      const pct = Math.min(100, Math.round(100 * c.have / c.need));
      return `<div class="badge-tile ${got ? 'got' : ''}" title="${esc(b.desc)}">${medal(b, !!got)}<b>${esc(b.name)}</b><span>${esc(b.desc)}</span>
        ${got ? `<small>Earned ${esc(date(got))}</small>` : `<small>${esc(c.text)}</small>${c.need > 1 ? `<i class="prog"><i style="width:${pct}%"></i></i>` : ''}`}</div>`;
    }).join('')}</div>`;
}

// ------------------------------------------------------------------ Progress
function ratingLine(rated){
  if (!rated) return '<p class="muted">Already attempted, so your rating didn’t change.</p>';
  const d = rated.delta, sign = d > 0 ? '+' : d < 0 ? '−' : '±';
  return `<p class="rate"><b>Rating ${rated.after}</b> <span class="${d > 0 ? 'up' : d < 0 ? 'down' : ''}">${sign}${Math.abs(d)}</span> <span class="muted">· puzzle rated ${rated.puzzle}</span></p>`;
}
/** Rating over time: a line with its latest value at the end. */
function ratingChart(){
  const hist = [[0, H.START_RATING], ...(prog.rating.hist || [])].map(([, r]) => r);
  if (hist.length < 3) return '<p class="muted">Your rating chart starts after a few rated puzzles.</p>';
  const W = 600, Hh = 160, pad = 8;
  const lo = Math.min(...hist) - 20, hi = Math.max(...hist) + 20;
  const x = i => pad + (i / (hist.length - 1)) * (W - pad * 2 - 56);
  const y = r => Hh - pad - ((r - lo) / (hi - lo)) * (Hh - pad * 2);
  const pts = hist.map((r, i) => `${x(i).toFixed(1)},${y(r).toFixed(1)}`).join(' ');
  const last = hist.at(-1), lx = x(hist.length - 1), ly = y(last);
  const base = y(H.START_RATING);
  return `<svg class="chart" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Rating over ${hist.length - 1} rated puzzles, now ${last}">
    <line x1="${pad}" x2="${W - 56}" y1="${base}" y2="${base}" stroke="#3f7a91" stroke-dasharray="4 5"/>
    <text x="${W - 60}" y="${base + 16}" fill="#9fc3c9" font-size="13" text-anchor="end">start ${H.START_RATING}</text>
    <polyline points="${pts}" fill="none" stroke="#ffefc2" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${lx}" cy="${ly}" r="5" fill="#ffefc2"/>
    <text x="${lx + 10}" y="${ly + 5}" fill="#eef7f5" font-size="16" font-weight="800">${last}</text></svg>`;
}
function leaderboardHTML(){
  if (!backend.shared) return `<p class="muted">The leaderboard needs a shared database: open WaterRest on Claude, or turn on Firebase for your own hosting (see FIREBASE.md in the repo).</p>`;
  if (!board) return '<p class="muted">Loading the leaderboard…</p>';
  if (!board.length) return '<p class="muted">Nobody’s rated yet. Solve a puzzle to get on the board.</p>';
  return `<div class="scroll"><table class="board"><thead><tr><th>#</th><th>Player</th><th class="num">Rating</th><th class="num">Solved</th><th class="num">Badges</th></tr></thead><tbody>
    ${board.map((r, i) => `<tr class="${r.me ? 'me' : ''}"><td class="num">${i + 1}</td><td>${esc(r.name || 'Someone')}${r.me ? ' (you)' : ''}</td><td class="num">${esc(r.rating)}</td><td class="num">${esc(r.solved ?? 0)}</td><td class="num">${esc(r.badges ?? 0)}</td></tr>`).join('')}
  </tbody></table></div>`;
}
function renderProgress(){
  sheet(false);
  const solved = solvedCount();
  const tried = Object.keys(prog.done).length;
  const lessonsDone = LESSONS.filter(L => lessonScore(L).ok >= 2).length;
  const rows = STAT_CATS.map(c => {
    const s = prog.stats[c] || {t: 0, c: 0};
    const pct = s.t ? Math.round(100 * s.c / s.t) : 0;
    return `<div class="bar"><span>${esc(CAT[c])}</span><span class="track"><span class="fill ${pct < 60 ? 'low' : ''}" style="width:${pct}%;display:block"></span></span><span>${s.t ? `${pct}% · ${s.c}/${s.t}` : 'not yet'}</span></div>`;
  }).join('');
  $('stage').innerHTML = `<h2>Your progress</h2>
    <div class="kpis four"><div><span class="big">${prog.rating.r}</span><small>rating · ${prog.rating.n} rated</small></div><div><span class="big">${solved}</span><small>solved of ${all.length}</small></div><div><span class="big">${tried ? Math.round(100 * solved / tried) : 0}%</span><small>first-try accuracy</small></div><div><span class="big">${prog.streak?.count || 0}</span><small>day streak · ${lessonsDone}/${LESSONS.length} lessons</small></div></div>
    <h2 style="margin-top:22px">Rating</h2>
    <p class="muted">Each first attempt is rated against the puzzle’s own rating: a best move wins, a playable move draws.</p>
    ${ratingChart()}
    <h2 style="margin-top:22px">Accuracy by lesson type</h2>
    <p class="muted">Counted on your first try at each puzzle.</p>
    <div class="bars">${rows}</div>
    ${badgesHTML()}`;
  const c = $('coach');
  c.innerHTML = `${notesSectionHTML()}<h2 style="margin-top:18px">Leaderboard</h2>${leaderboardHTML()}
    <h2 style="margin-top:18px">Your account</h2><p class="muted">${esc(backend.label())}</p>
    ${backend.canSignIn ? '<div class="go"><button data-acc="signin">Sign in with Google</button></div>' : ''}
    ${backend.canRename ? `<label for="boardName" class="muted">Name on the leaderboard</label><div class="go"><input id="boardName" maxlength="24" value="${esc((board || []).find(r => r.me)?.name || '')}" style="flex:1;min-height:44px;border-radius:12px;border:1px solid var(--edge);background:var(--bg);padding:0 12px;font-size:16px"><button class="alt" data-acc="rename">Save</button></div>` : ''}
    <div class="go"><button class="alt" data-reset>Reset progress</button></div><p class="muted" id="resetNote"></p>`;
  c.querySelectorAll('[data-acc]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try {
      if (b.dataset.acc === 'signin') {
        // Bring this browser's progress into the account, then join the leaderboard.
        await backend.signIn(); const saved = await backend.loadProgress(); if (saved) prog = mergeProgress(prog, saved); saveProgress();
        backend.savePlayer({rating: prog.rating.r, n: prog.rating.n, solved: solvedCount(), badges: Object.keys(prog.badges).length}).catch(() => {});
      }
      if (b.dataset.acc === 'rename') await backend.rename($('boardName').value);
      board = null; render(); loadBoard();
    } catch { b.disabled = false; b.textContent = 'Didn’t work, try again'; }
  });
  wireNotesSection();
  if (scrollToNotes) { scrollToNotes = false; $('notesSection')?.scrollIntoView({block: 'start'}); }
  const r = c.querySelector('[data-reset]');
  r.onclick = () => {
    if (r.dataset.armed) { prog = emptyProgress(); saveProgress(); backend.savePlayer({rating: prog.rating.r, n: 0, solved: 0}).catch(() => {}); render(); return; }
    r.dataset.armed = '1'; r.textContent = 'Tap again to reset'; $('resetNote').textContent = 'This clears solved puzzles, stats, your rating and your streak.';
  };
  if (board === null && backend.shared && !loadBoard.busy) loadBoard();
}
function notesSectionHTML(){
  const list = notesEntries();
  const items = list.map(e => `<li><a href="#${esc(e.code)}" class="code-link">${esc(e.code)}</a> <span class="muted">${esc([e.players && `${e.players}p`, e.category, e.result].filter(Boolean).join(' · '))}</span><p>${noteLinked(e.code, e.note).replace(/\n/g, '<br>')}</p></li>`).join('');
  return `<h2 id="notesSection">Puzzle notes</h2>
    <p class="muted">${list.length ? `${list.length} note${list.length === 1 ? '' : 's'}, kept in this browser. Export them to send as feedback: each comes with the puzzle code, the answer and the move you chose.` : 'No notes yet. Open any puzzle and write in “My notes” under it; they collect here for export.'}</p>
    ${list.length ? `<div class="go"><button data-nx="copy">Copy all for feedback</button><button class="alt" data-nx="md">Download .md</button><button class="alt" data-nx="json">Download .json</button><button class="alt" data-nx="clear">Clear notes</button></div>
    <p class="muted" id="notesMsg"></p><ol class="notelist">${items}</ol>` : ''}`;
}
function wireNotesSection(){
  document.querySelectorAll('[data-nx]').forEach(b => b.onclick = async () => {
    const x = b.dataset.nx, msg = $('notesMsg');
    if (x === 'copy') { const ok = await copyText(notesMarkdown()); msg.textContent = ok ? 'Copied. Paste it into the chat.' : 'Your browser blocked copying: use Download .md instead.'; }
    if (x === 'md') download(`waterrest-notes-${today()}.md`, notesMarkdown(), 'text/markdown');
    if (x === 'json') download(`waterrest-notes-${today()}.json`, JSON.stringify(notesEntries(), null, 1), 'application/json');
    if (x === 'clear') {
      if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again to clear'; msg.textContent = 'This deletes every note in this browser. Export them first if you need them.'; return; }
      notes = {}; try { localStorage.setItem(NOTES_KEY, '{}'); } catch {} render();
    }
  });
}
async function loadBoard(){
  loadBoard.busy = true;
  try { board = await backend.leaderboard(); } catch { board = []; }
  loadBoard.busy = false;
  if (mode === 'progress') render();
}

// ------------------------------------------------------------------ Play against bots
const BOT_DELAY = 750;
function newGame(cfg){
  const seed = Math.floor(Math.random() * 1e9);
  const setup = {numPlayers: cfg.players, seed, config: cfg.rainbow ? H.RAINBOW_VARIANT : undefined};
  game = {setup, cfg, S: H.createGame(setup), sel: null, feedback: null, hint: null, timer: null};
  saveGame(); render(); botTurn();
}
function saveGame(){ try { localStorage.setItem('waterrest-game', JSON.stringify(game ? {setup: game.setup, cfg: game.cfg, recorded: !!game.recorded, actions: game.S.history.map(h => h.type === 'clue' ? {type:'clue', target:h.target, clue:h.clue} : {type:h.type, cardOrder:h.card.order})} : null)); } catch {} }
function loadGame(){
  try {
    const g = JSON.parse(localStorage.getItem('waterrest-game') || 'null');
    if (g) game = {setup: g.setup, cfg: g.cfg, recorded: !!g.recorded, S: H.replay(g.setup, g.actions), sel: null, feedback: null, hint: null, timer: null};
  } catch { game = null; }
}
function botTurn(){
  clearTimeout(game?.timer);
  if (!game || game.tl || game.S.status !== 'ongoing' || game.S.currentPlayer === 0 || mode !== 'play') return;
  game.timer = setTimeout(() => {
    if (!game || game.tl || mode !== 'play') return;
    const before = game.S, rects = cardRects();
    // Strong bots also play their top moves out a couple of rounds before choosing.
    const move = game.cfg.strong !== false ? H.chooseMove(before) : H.recommend(before)[0];
    game.S = H.applyAction(before, move.action);
    saveGame(); render(); animateMove(before, game.S, rects); botTurn();
  }, BOT_DELAY);
}
function playMove(action){
  const before = game.S, rects = cardRects();
  game.feedback = game.cfg.coach ? {...H.gradeAction(before, action), before} : null;
  game.S = H.applyAction(before, action);
  game.sel = null; game.hint = null;
  saveGame(); render(); animateMove(before, game.S, rects); botTurn();
}
function renderPlay(){
  if (!game) {
    sheet(false);
    const cfg = renderPlay.cfg ||= {players: 3, rainbow: true, coach: true, strong: true};
    $('stage').innerHTML = `<h2>Play a game</h2>
      <p class="muted">You’re P0. The other seats are bots that play exactly by the table’s conventions.</p>
      <p><b>Players</b></p><div class="chips">${[2,3,4,5].map(n => `<button class="chip ${cfg.players === n ? 'on' : ''}" data-n="${n}">${n}</button>`).join('')}</div>
      <label class="toggle"><input type="checkbox" id="optRainbow" ${cfg.rainbow ? 'checked' : ''}> Rainbow as a sixth colour (jellyfish, one of each number)</label>
      <label class="toggle"><input type="checkbox" id="optCoach" ${cfg.coach ? 'checked' : ''}> Coach me: grade each of my moves</label>
      <label class="toggle"><input type="checkbox" id="optStrong" ${cfg.strong !== false ? 'checked' : ''}> Strong bots: look a couple of rounds ahead before choosing (slower)</label>
      <div class="go"><button data-start>Deal</button></div>`;
    $('stage').querySelectorAll('[data-n]').forEach(b => b.onclick = () => { cfg.players = +b.dataset.n; render(); });
    $('optRainbow').onchange = e => { cfg.rainbow = e.target.checked; };
    $('optCoach').onchange = e => { cfg.coach = e.target.checked; };
    $('optStrong').onchange = e => { cfg.strong = e.target.checked; };
    $('stage').querySelector('[data-start]').onclick = () => newGame({...cfg});
    $('coach').innerHTML = `<h2>Playing with bots</h2><p class="muted">Bots save, clue, bridge and bluff by the same rules the puzzles teach. Ask for a hint any time on your turn.</p>`;
    return;
  }
  if (game.tl) return renderTimeline();
  const S = game.S, myTurn = S.status === 'ongoing' && S.currentPlayer === 0;
  const over = S.status !== 'ongoing';
  const labels = Object.fromEntries(Array.from({length: S.config.numPlayers}, (_, p) => [p, p === 0 ? 'You' : `Bot P${p}`]));
  const m = {sel: game.sel?.type === 'card' ? game.sel.order : null, hit: new Set(game.sel?.type === 'clue' && game.sel.clue ? H.clueTouches(S, game.sel.target, game.sel.clue) : [])};
  $('stage').innerHTML = tableHTML(S, 0, {marks: m, canAct: myTurn, reveal: over, labels, badge: over ? `Final score ${H.score(S)}` : myTurn ? 'Your turn' : `P${S.currentPlayer} is thinking`});
  wireTable(t => { if (myTurn) { game.sel = {type:'clue', target:t, clue:null}; render(); } },
            o => { if (myTurn) { game.sel = {type:'card', order:o}; render(); } });
  const c = $('coach');
  sheet(false);
  const lines = gameLog();
  if (game.sel && myTurn) { const sel = game.sel; requestAnimationFrame(() => { if (game?.sel === sel) showPop(S, 0, sel, a => a ? (removePop(), playMove(a)) : (game.sel = null, removePop(), render()), render); }); }
  else removePop();
  const hz = humanizer(0);
  const fb = game.feedback;
  const fbHTML = fb ? `<div class="move ${fb.verdict === 'correct' ? 'best' : 'yours'}"><b>Your last move: ${VERDICT[fb.verdict]}</b>${hz(fb.chosen.reason)}${fb.verdict !== 'correct' ? `<br><span class="muted">Best was ${hz(H.describeAction(fb.before, fb.best.action)).replace(/^./, x => x.toLowerCase())}: ${hz(fb.best.reason)}</span>
    <br>${fb.saved ? `<span class="muted">Saved as puzzle ${esc(fb.saved)}: find it under My puzzles.</span>` : '<button class="link" data-g="savepz">Save this position as a puzzle</button>'}` : ''}</div>` : '';
  if (over && !game.recorded) {
    game.recorded = true;
    const sc = H.score(S), max = H.maxPossibleScore(S.config);
    prog.games.played++; prog.games.best = Math.max(prog.games.best, sc);
    if (sc === max) { if (S.config.suits.includes('rainbow')) prog.games.rainbowPerfect++; else prog.games.perfect++; }
    checkBadges(); saveProgress(); saveGame();
  }
  const endText = {perfect: 'A perfect show: every stack complete.', strikeout: 'Three strikes. The animals woke up.', 'deck-out': 'The deck ran out and the final round is done.'}[S.status];
  c.innerHTML = `${over ? `<div class="verdict ${S.status === 'strikeout' ? 'v-mistake' : 'v-correct'}">Score ${H.score(S)}</div><p class="muted">${esc(endText || '')}</p>` : `<h2>${myTurn ? 'Your turn' : `P${S.currentPlayer} is thinking…`}</h2>`}
    ${fbHTML}
    ${myTurn ? `<div class="go"><button class="alt" data-g="hint">Hint</button></div>${game.hint ? `<div class="move best"><b>${hz(H.describeAction(S, game.hint.action))}</b>${hz(game.hint.reason)}${ruleChips(game.hint)}</div>` : ''}` : ''}
    <details open><summary>Last moves</summary><ol class="log">${lines.slice(-8).map(l => `<li class="${/^P0\b/.test(l) ? 'you' : ''}">${hz(l)}</li>`).join('') || '<li class="muted">No moves yet</li>'}</ol></details>
    <div class="go"><button class="${over ? '' : 'alt'}" data-g="new">New game</button></div>`;
  c.querySelectorAll('[data-g]').forEach(b => b.onclick = () => {
    if (b.dataset.g === 'hint') { game.hint = H.recommend(S)[0]; render(); }
    if (b.dataset.g === 'savepz' && game.feedback) { game.feedback.saved = saveMine(game.feedback.before); render(); }
    if (b.dataset.g === 'new') { clearTimeout(game.timer); game = null; saveGame(); render(); }
  });
}
function gameLog(){
  // Rebuild the readable log by replaying the game once.
  let g = H.createGame({...game.setup});
  return game.S.history.map(h => {
    const a = h.type === 'clue' ? {type:'clue', target:h.target, clue:h.clue} : {type:h.type, cardOrder:h.card.order};
    const next = H.applyAction(g, a), line = moveText(g, next.history.at(-1));
    g = next; return line;
  });
}

// ------------------------------------------------------------------ shell
const opts = (list, cur) => list.map(([v, t]) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(t)}</option>`).join('');
function renderNav(){
  const nav = $('nav');
  if (mode !== 'puzzles') { nav.innerHTML = ''; return; }
  nav.innerHTML = `<label for="filter" class="muted">Show</label>
    <select id="filter">
      ${opts([['all','All puzzles'],['open','Not solved yet'],['noted',`With my notes (${noteCount()})`],['play-clue','Play clues'],['save','Saves'],['bridge,bluff-clue','Bridges and bluffs'],['discard-chop,discard-trash','Discards'],['play','Known plays'],['rainbow','Rainbow games']], filter)}
      <optgroup label="Practise a convention">${opts(GUIDE.filter(g => g.test && all.some(g.test)).map(g => [`tag:${g.id}`, `${g.name} (${all.filter(g.test).length})`]), filter)}</optgroup>
      <optgroup label="Yours">${opts([['review', `Due for review (${dueForReview().length})`], ['mine', `My puzzles (${minePuzzles().length})`]], filter)}</optgroup>
    </select>
    <select id="players" aria-label="Number of players">
      ${opts(innerWidth <= 600 ? [['all','All p.'],['2','2p'],['3','3p'],['4','4p'],['5','5p']] : [['all','Players'],['2','2 players'],['3','3 players'],['4','4 players'],['5','5 players']], players)}
    </select>
    <button id="prev" aria-label="Previous puzzle">‹</button><button id="next" aria-label="Next puzzle">›</button>
    <button id="rand" aria-label="Random puzzle not solved yet" title="Random puzzle"><svg viewBox="0 0 24 24" aria-hidden="true" width="22" height="22"><rect x="4" y="4" width="16" height="16" rx="4" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="9" cy="9" r="1.6" fill="currentColor"/><circle cx="15" cy="15" r="1.6" fill="currentColor"/><circle cx="15" cy="9" r="1.6" fill="currentColor"/><circle cx="9" cy="15" r="1.6" fill="currentColor"/></svg></button>
    <button id="findBtn" aria-label="Go to a puzzle by code" title="Go to a puzzle"><svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M15 15l5 5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>
    <form id="findForm" class="find" role="search"><input id="find" type="search" inputmode="search" autocomplete="off" placeholder="Go to WR-code, id or #" aria-label="Go to a puzzle by code, id or number"></form>`;
  $('filter').onchange = e => {
    filter = e.target.value;
    if (filter === 'noted' && !noteCount()) { toast('No notes yet. Open a puzzle and write in “My notes”.'); filter = 'all'; }
    if ((filter === 'review' && !dueForReview().length) || (filter === 'mine' && !minePuzzles().length)) {
      toast(filter === 'review' ? 'Nothing due for review. Missed puzzles come back a day later.' : 'No puzzles of your own yet. In Play, with the coach on, save a position where it disagreed with you.');
      filter = 'all';
    }
    openPuzzle(filtered(), 0, {kind:'browse'});
  };
  $('players').onchange = e => {
    players = e.target.value;
    try { localStorage.setItem('waterrest-players', players); } catch {}
    openPuzzle(filtered(), 0, {kind:'browse'});
  };
  $('prev').onclick = () => openPuzzle(ps.list, ps.idx - 1, ps.ctx);
  $('next').onclick = () => openPuzzle(ps.list, ps.idx + 1, ps.ctx);
  $('rand').onclick = () => { const list = ps?.ctx.kind === 'browse' ? ps.list : filtered(); openPuzzle(list, randomIndex(list), {kind:'browse'}); };
  // On phones the search box hides behind a button, so the controls fit on one line.
  $('findBtn').onclick = () => { const n = $('nav'); n.classList.toggle('searching'); if (n.classList.contains('searching')) $('find').focus(); };
  $('find').onblur = () => setTimeout(() => { if (!$('find')?.value) $('nav')?.classList.remove('searching'); }, 150);
  $('findForm').onsubmit = e => {
    e.preventDefault();
    const q = $('find').value;
    if (findPuzzle(q)) { $('find').value = ''; $('nav')?.classList.remove('searching'); }
    else toast(`No puzzle matches “${esc(q)}”. Try a code like WR-X36644, an id like 4p-rainbow-s7101-t33, or a number.`);
  };
}
let sheetMin = false;
function render(){
  if (!all.length) return;
  if (!(ps?.sel && !ps.result && (mode === 'puzzles' || ps.ctx.kind === mode)) && !(mode === 'play' && game?.sel)) removePop();
  $('coach').classList.remove('tlmode'); document.body.classList.remove('tlview');
  renderScreen();
  addHandle();
  updateFab();
  updateHbar();
  updateNoteSheet();
}
/** On phones an open panel gets a handle to shrink it out of the way, and to bring it back. */
function addHandle(){
  const c = $('coach'), open = c.classList.contains('open') && innerWidth < 900;
  c.classList.toggle('min', open && sheetMin);
  if (!open) return;
  c.insertAdjacentHTML('afterbegin', `<button class="grab" aria-label="${sheetMin ? 'Show the panel' : 'Shrink the panel'}" aria-expanded="${!sheetMin}"><i></i><span>${sheetMin ? 'Show panel' : 'Hide panel'}</span></button>`);
  c.querySelector('.grab').onclick = () => { sheetMin = !sheetMin; c.classList.toggle('min', sheetMin); render(); };
}
function renderScreen(){
  document.querySelectorAll('.tabs a').forEach(a => a.setAttribute('aria-current', a.dataset.mode === mode ? 'page' : 'false'));
  renderNav();
  const solved = solvedCount(), rt = `Rating ${prog.rating.r}`;
  const sub = {puzzles: ps ? `Puzzle ${ps.idx + 1} of ${ps.list.length} (${ps.list.filter(p => prog.done[p.id] === 'correct').length} solved) · ${ps.P.setup.numPlayers} players${prog.done[ps.P.id] === 'correct' ? ' · ✓ solved' : prog.done[ps.P.id] !== undefined ? ' · tried' : ''} · ${rt}` : rt, learn: `Learn the conventions · ${rt}`, daily: `Daily 10 · ${rt}`, play: 'Play against convention bots', progress: `${rt} · ${solved} solved`};
  $('sub').textContent = sub[mode];
  if (ps && (mode === 'puzzles' || ps.ctx.kind === mode)) return renderPuzzle();
  if (mode === 'learn') return renderLearn();
  if (mode === 'daily') return renderDaily();
  if (mode === 'play') return renderPlay();
  if (mode === 'progress') return renderProgress();
  openPuzzle(filtered(), randomIndex(filtered()), {kind:'browse'});
}
function route(){
  const h = location.hash.slice(1);
  const modes = ['puzzles','learn','daily','play','progress'];
  if (ps?.tl?.timer) clearInterval(ps.tl.timer);
  if (game?.tl?.timer) clearInterval(game.tl.timer);
  if (game?.timer) clearTimeout(game.timer);
  if (h.startsWith('guide-') && guideById(h.slice(6))) { mode = 'learn'; lesson = null; ps = null; guideOpen = h.slice(6); guideScrolled = false; render(); return; }
  guideOpen = null;
  if (modes.includes(h)) {
    mode = h;
    if (mode === 'puzzles') { if (!ps || ps.ctx.kind !== 'browse' || (filter !== 'all' && !filtered().includes(ps.P))) ps = null; }
    else if (!ps || ps.ctx.kind !== mode) ps = null;
    if (mode === 'play' && !game) loadGame();
  } else {
    mode = 'puzzles';
    const [code, at] = h.toUpperCase().split('@');
    if (byCode.has(code)) {
      filter = 'all'; openPuzzle(all, all.indexOf(byCode.get(code)), {kind:'browse'});
      if (at && /^\d+$/.test(at)) jumpToMove(+at);
      return;
    }
    // Not in today's set: an older code. Rebuild that exact position from the archive.
    if (/^WR-[A-Z0-9]{5,6}$/.test(code)) { openArchived(code, at && /^\d+$/.test(at) ? +at : null); return; }
    const i = filtered().findIndex(p => p.id === h);
    if (i >= 0) { openPuzzle(filtered(), i, {kind:'browse'}); return; }
  }
  const toNotes = scrollToNotes;
  render(); if (!toNotes) scrollTo({top: 0});
  if (mode === 'play') botTurn();
}

let archive = null;
async function openArchived(code, at){
  try {
    archive ||= await (await fetch('archive.json')).json();
    const e = archive[code];
    if (!e) { render(); toast?.(`No puzzle ${code}`); return; }
    const P = H.puzzleFromArchive(code, e, {rainbow: H.RAINBOW_VARIANT});
    filter = 'all';
    openPuzzle([P], 0, {kind:'browse'});
    if (at != null) jumpToMove(at);
  } catch { render(); }
}

addEventListener('hashchange', () => { closeHistory(); route(); });
$('fab').onclick = openHistoryView;
// The phone layout puts the history button on the table's top line instead.
$('stage').addEventListener('click', e => { if (e.target.closest('[data-trash]')) return openTrash(); if (e.target.closest('[data-hist]')) { if (activeTL()) openHistory(); else openHistoryView(); } });
// Swipe the table left or right to step through the timeline.
let swipe = null;
$('stage').addEventListener('touchstart', e => { if (activeTL()) swipe = {x: e.touches[0].clientX, y: e.touches[0].clientY}; }, {passive: true});
$('stage').addEventListener('touchend', e => {
  if (!swipe || !activeTL()) return;
  const dx = e.changedTouches[0].clientX - swipe.x, dy = e.changedTouches[0].clientY - swipe.y;
  swipe = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) timelineControl(dx < 0 ? 'next' : 'prev');
}, {passive: true});
$('pop').onclick = e => { if (e.target === $('pop')) closeHistory(); };
addEventListener('resize', () => { updateFab(); updateHbar(); });
addEventListener('keydown', e => {
  if (e.target.closest('textarea,input,select')) return;
  if (mode === 'puzzles' && ps && !ps.sel && !ps.tl && !activeTL()) { if (e.key === 'ArrowRight') openPuzzle(ps.list, ps.idx + 1, ps.ctx); if (e.key === 'ArrowLeft') openPuzzle(ps.list, ps.idx - 1, ps.ctx); }
  if (e.key === 'Escape' && !$('pop').hidden) return closeHistory();
  if (e.key === 'Escape' && popCancel) { const f = popCancel; removePop(); return f(); }
  if (e.key === 'Escape' && sheetOn) return closeNoteSheet();
  if (e.key === 'Escape') { if (activeTL()) return timelineControl('close'); if (ps) { ps.sel = null; ps.report = null; } if (game) game.sel = null; render(); }
  if ((e.key === 'n' || e.key === 'N') && ps && (mode === 'puzzles' || ps.ctx.kind === mode)) { e.preventDefault(); return openNoteSheet(!!activeTL() && !atPuzzle()); }
  if (activeTL()) { if (e.key === 'ArrowRight') { e.preventDefault(); timelineControl('next'); } if (e.key === 'ArrowLeft') { e.preventDefault(); timelineControl('prev'); } }
});

async function start(){
  const res = await fetch('puzzles.json');
  const total = +res.headers.get('content-length') || 0;
  const reader = res.body.getReader(); const parts = []; let got = 0;
  for (;;) { const {done, value} = await reader.read(); if (done) break; parts.push(value); got += value.length; $('sub').textContent = `Loading puzzles… ${(got / 1024) | 0} KB${total ? ` of ${(total / 1024) | 0} KB` : ''}`; }
  all = JSON.parse(new TextDecoder().decode(await new Blob(parts).arrayBuffer()));
  for (const p of all) { p.code = p.code || puzzleCode(p.id); byCode.set(p.code, p); }
  if (byCode.size !== all.length) console.warn('Two puzzles share a code');
  minePuzzles(); // registers their MY- codes for links
  checkBadges(true);
  route();
  connectBackend();
}
start().catch(e => { $('stage').innerHTML = `<p>Couldn’t load the puzzles: ${esc(e.message)}</p>`; });
}
