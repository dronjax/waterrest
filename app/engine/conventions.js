// The table's conventions, layered on top of the rules engine.
//
//  1. Discard: always the oldest unclued card (the "chop").
//  2. Play order: newest first.
//  3. Clues are play clues by default (color or number).
//  4. Save: a number clue, or a color clue on a rainbow card, that touches the
//     chop and lands on a unique (critical) card means "don't discard this".
//     The same clue on a non-unique card is still a play clue.
//  5. Focus: when a clue touches several new cards, the card that is most
//     likely playable is the one being clued, ties going to the newest. A
//     number clue that touches the chop focuses the chop.
//  6. Bridge: if a play clue lands on a card that is not playable yet, the
//     missing cards are in other players' hands. Whoever holds the next one
//     plays it: from a clued card, or blind from their newest unclued card.
//
// Every function here reasons only from what the acting player can know:
// their own cards through clues and conventions, everyone else's by sight.
import { applyAction, copiesOf, clueableSuits, clueTouches, createGame, isPlayable, isRainbow, legalActions, } from './engine.js';
import { isCritical, isTrash } from './analysis.js';
const RULE_OF = {
    direct: '3', save: '1', 'own-clued': '3', bridge: '3', bluff: '4', 'trash-bluff': '4', 'self-bridge': '3', ladder: '4',
};
/** The rules behind each kind of move. */
export const RULES_FOR = {
    play: [3], 'too-early': [3], gamble: [3], 'blind-play': [4], bomb: [6], bridge: [3, 4],
    save: [1, 2], 'play-clue': [1, 2, 3, 6], 'bluff-clue': [4, 6], 'fill-in-clue': [6], stall: [1, 6], 'trash-clue': [1, 6], gentleman: [4, 6], positional: [4, 6], sarcastic: [4, 6], scream: [1, 6], 'duplicate-clue': [6],
    'bad-clue': [5], 'discard-chop': [6], 'discard-trash': [4, 6], 'bad-discard': [6],
};
// ---------------------------------------------------------------- helpers
const sameId = (a, b) => a.suit === b.suit && a.rank === b.rank;
const idKey = (c) => `${c.suit}:${c.rank}`;
export const cardName = (c) => `${c.suit} ${c.rank}`;
export const clueName = (c) => (c.kind === 'suit' ? c.suit : String(c.rank));
const playerName = (p) => `player ${p}`;
export function actionKey(a) {
    if (a.type === 'clue')
        return `clue:${a.target}:${clueName(a.clue)}`;
    return `${a.type}:${a.cardOrder}`;
}
/** The oldest unclued card in a hand: the next card that player discards. */
export function chopOf(state, player) {
    const hand = state.hands[player];
    for (let i = hand.length - 1; i >= 0; i--) {
        if (!state.knowledge[hand[i]].clued)
            return hand[i];
    }
    return null;
}
export function newestUnclued(state, player) {
    return state.hands[player].find((o) => !state.knowledge[o].clued) ?? null;
}
/** Copies of each card that are visible to someone who cannot see the `hidden` players' hands. */
const VISIBLE_CACHE = new WeakMap();
function visibleCounts(state, hidden) {
    // States are never changed after they're made, so the counts can be cached per state.
    let byHidden = VISIBLE_CACHE.get(state);
    if (!byHidden)
        VISIBLE_CACHE.set(state, (byHidden = new Map()));
    const ck = hidden.join(',');
    const hit = byHidden.get(ck);
    if (hit)
        return hit;
    const counts = new Map();
    byHidden.set(ck, counts);
    const add = (c) => counts.set(idKey(c), (counts.get(idKey(c)) ?? 0) + 1);
    for (const o of state.discardPile)
        add(state.cards[o]);
    for (const suit of state.config.suits) {
        for (let r = 1; r <= (state.stacks[suit] ?? 0); r++)
            add({ suit, rank: r });
    }
    state.hands.forEach((hand, p) => {
        if (!hidden.includes(p))
            for (const o of hand)
                add(state.cards[o]);
    });
    return counts;
}
/** Card identities still possible from clue knowledge, weighted by copies unaccounted for. */
export function knowledgeCandidates(state, order, hidden) {
    const k = state.knowledge[order];
    const seen = new Map(visibleCounts(state, hidden));
    // Cards in hidden hands that clues pin down exactly are as good as seen.
    for (const q of hidden)
        for (const o of state.hands[q] ?? []) {
            const x = state.knowledge[o];
            if (o === order)
                continue;
            const pin = PINNED.get(o);
            const id = pin ?? (x.possibleSuits.length === 1 && x.possibleRanks.length === 1 ? { suit: x.possibleSuits[0], rank: x.possibleRanks[0] } : null);
            if (!id)
                continue;
            const key = idKey(id);
            seen.set(key, (seen.get(key) ?? 0) + 1);
        }
    const out = [];
    for (const suit of k.possibleSuits) {
        for (const rank of k.possibleRanks) {
            const id = { suit, rank };
            const weight = copiesOf(state.config, suit, rank) - (seen.get(idKey(id)) ?? 0);
            if (weight > 0)
                out.push({ id, weight });
        }
    }
    return out;
}
/**
 * What a card can be from `viewer`'s point of view: clue knowledge, cards they
 * can see, and any convention note on the card.
 */
/** Experiment switches: WR_OFF=1,3 turns those fixes off (benchmarking only). */
const OFF = new Set((globalThis.process?.env?.WR_OFF ?? '').split(','));
/** Rules still being tried, off unless named in WR_ON. */
const ON = new Set((globalThis.process?.env?.WR_ON ?? '').split(','));
/** Which inference decided the last cardCandidates call (diagnostics only). */
export const CAND_TAG = { v: '' };
const GT_TRASH_OFF = { v: false };
/** My own cards a convention pins down: a teammate who sees them knows them too (set while judging their view). */
const PINNED = new Map();
/** Was this card already played by history entry `at`? */
function trashAt(state, id, at) {
    const played = state.history.slice(0, Math.max(0, at)).filter((e) => e.type === 'play' && e.success && e.card.suit === id.suit).length;
    return id.rank <= played;
}
export function cardCandidates(state, order, viewer, notes, hidden = [viewer]) {
    let out = withSiblings(state, order, notes, hidden, cardCandidatesInner(state, order, viewer, notes, hidden));
    out = withPositional(state, order, hidden, out);
    // Off the focus, dropping dead readings must not end in a known play the clue never promised
    // (3p seed 8203: a red clue's dead red 1 beside its focus isn't a red 2 to play).
    // Only a play the clue itself would have promised: playable when it was given. One that became
    // playable later, as the stack climbed, is just good touch (g4 move 51: P2's other purple from a
    // purple clue at purple 2 isn't the dead 1, so with purple on 4 it's the 5).
    const touchedAt = state.history.findIndex((h) => h.type === 'clue' && h.touched.includes(order));
    const promised = (id) => OFF.has('gtlate') || trashAt(state, { suit: id.suit, rank: (id.rank - 1) }, touchedAt) || id.rank === 1;
    if (out.length > 0 && !notes.has(order) && state.knowledge[order].clued && out.every((c) => isPlayable(state, c.id)) && out.some((c) => promised(c.id))) {
        GT_TRASH_OFF.v = true;
        try {
            out = withPositional(state, order, hidden, withSiblings(state, order, notes, hidden, cardCandidatesInner(state, order, viewer, notes, hidden)));
        }
        finally {
            GT_TRASH_OFF.v = false;
        }
    }
    return out;
}
/** A card a positional discard points at is one that plays soon (unseen to its holder). */
function withPositional(state, order, hidden, out) {
    if (POS_BUSY.v || out.length < 2 || state.drawPile.length > positionalDeck(state))
        return out;
    const owner = state.hands.findIndex((h) => h.includes(order));
    if (owner < 0 || !hidden.includes(owner))
        return out;
    if (!positionalMarks(state, owner, hidden).has(order))
        return out;
    const st = stacksAfterClued(state, state.history.length, hidden);
    const soon = out.filter((c) => playsSoon(st, c.id, state));
    return soon.length > 0 ? soon : out;
}
/** A last copy that a convention pins on another of my clued cards isn't this card too
 *  (g4: P2's bluffed purple is the purple 4, the only one left, so the other purple is the 5). */
function withSiblings(state, order, notes, hidden, out) {
    if (OFF.has('sibpin') || out.length < 2 || !state.knowledge[order].clued)
        return out;
    const owner = state.hands.findIndex((h) => h.includes(order));
    if (owner < 0)
        return out;
    const pinned = [];
    for (const o of state.hands[owner]) {
        const note = notes.get(o);
        if (o === order || !note || note.unclear || note.sameAs !== undefined)
            continue;
        const k = knowledgeCandidates(state, o, hidden);
        const live = liveOptions(state, note).filter((id) => k.some((c) => sameId(c.id, id)));
        if (live.length === 1)
            pinned.push(live[0]);
    }
    if (pinned.length === 0)
        return out;
    const left = out.filter((c) => {
        const n = pinned.filter((id) => sameId(id, c.id)).length;
        return n === 0 || c.weight > n;
    });
    return left.length > 0 ? left : out;
}
function cardCandidatesInner(state, order, viewer, notes, hidden = [viewer]) {
    let base = knowledgeCandidates(state, order, hidden);
    // Good touch against cards already clued: a clue doesn't land on a copy of a card the giver
    // could see clued in another hand before it (g4: P1's yellow clue on P3's yellows can't be the
    // yellow 1, P2's 1 was clued first). Only cards the reader can see too.
    if (!OFF.has('gtvis') && state.knowledge[order].clued) {
        const owner0 = state.hands.findIndex((h) => h.includes(order));
        const firstClue = (o) => state.history.findIndex((h) => h.type === 'clue' && h.touched.includes(o));
        const mine = firstClue(order);
        if (owner0 >= 0 && mine >= 0) {
            const giver = state.history[mine].player;
            const taken = state.hands.flatMap((h, q) => q === owner0 || q === giver || hidden.includes(q) ? [] :
                h.filter((o) => state.knowledge[o].clued && firstClue(o) >= 0 && firstClue(o) < mine).map((o) => state.cards[o]));
            // Copies clued first that have since been played or discarded still count (g4: after
            // P2 plays its yellow 1, P3's focus yellow still isn't the yellow 1). Focus only: a clue can't
            // avoid touching a dead copy on its other cards.
            for (const h of state.history) {
                if (OFF.has('gtplay') || !notes.has(order) || notes.get(order).sameAs !== undefined || h.type !== 'play' || h.player === owner0 || h.player === giver)
                    continue;
                if ((state.stacks[h.card.suit] ?? 0) < h.card.rank)
                    continue;
                const fc = firstClue(h.card.order);
                if (fc < 0 || fc >= mine)
                    continue;
                // Only when the clue would otherwise read as nothing but that dead card: a giver can be
                // wrong, and a played copy's identity is safe to keep in mind as trash.
                const allowed = notes.get(order).allowed;
                const narrowed = base.filter((c) => allowed.some((a) => sameId(a, c.id)));
                if (narrowed.length > 0 && narrowed.every((c) => sameId(c.id, h.card)))
                    taken.push(h.card);
            }
            if (taken.length > 0) {
                const kept = base.filter((c) => !taken.some((x) => sameId(x, c.id)));
                if (kept.length > 0)
                    base = kept;
            }
        }
    }
    // Discard inference: a card I know is somewhere in my hand. If my clues leave only
    // this card able to be it, it's this one.
    const owner = state.hands.findIndex((h) => h.includes(order));
    if (owner === viewer || hidden.includes(owner)) {
        for (const id of heldByInference(state, owner)) {
            const could = (o) => knowledgeCandidates(state, o, hidden).some((c) => sameId(c.id, id));
            const hand = state.hands[owner].filter((o) => o < id.before && could(o));
            // Only when what my clues tell me leaves exactly one card that could be it.
            if (hand.length === 1 && hand[0] === order && state.knowledge[order].clued)
                base = base.filter((c) => sameId(c.id, id));
        }
    }
    // A duplicate discard: a teammate threw away a clued card that's still needed (not playable,
    // so not a gentleman's discard). They only would if they saw another copy; if I see none
    // anywhere, it's my newest unclued card at that time (g2 move 54: P2's red 4 → P0's slot).
    if (owner >= 0 && (owner === viewer || hidden.includes(owner)) && !state.knowledge[order].clued) {
        const id = duplicateTold(state, owner, order, hidden);
        if (id && base.some((c) => sameId(c.id, id)))
            base = base.filter((c) => sameId(c.id, id));
        else {
            // The last copy is placed on another of my cards: this one isn't it.
            for (const o of state.hands[owner]) {
                if (o === order || state.knowledge[o].clued)
                    continue;
                const other = duplicateTold(state, owner, o, hidden);
                if (other && isCritical(state, other)) {
                    const rest = base.filter((c) => !sameId(c.id, other));
                    if (rest.length > 0)
                        base = rest;
                }
            }
        }
    }
    // What didn't happen: the player right before me had a clue to spend and didn't save my
    // chop, so my chop isn't a last copy (they'd have saved it).
    if (owner >= 0 && (owner === viewer || hidden.includes(owner)) && order === chopOf(state, owner) && notSavedByPrevious(state, owner, order)) {
        // Not a card that only became a last copy through their own move: they just threw away the
        // other copy (blind to it), so when they chose, mine wasn't a last copy yet (3p seed 5018 turns
        // 22-23: P0 discards a red 4, P1 then throws the other one off its chop).
        const last = state.history[state.history.length - 1];
        const justLost = !OFF.has('justlost') && last && last.type !== 'clue' && (last.type === 'discard' || !last.success) ? last.card : null;
        const safe = base.filter((c) => !isCritical(state, c.id) || isTrash(state, c.id) || (justLost !== null && sameId(c.id, justLost)));
        // It only rules out last copies for discarding: it never turns an unclued card into a
        // known play (g2: P0's chop read as "only the green 2" and was the last rainbow 5).
        const makesPlay = safe.every((c) => isPlayable(state, c.id)) && !base.every((c) => isPlayable(state, c.id));
        if (safe.length > 0 && !makesPlay)
            base = safe;
    }
    // The promise moves: a clue promised a card, the delay message said it isn't the focus, so
    // it's another card the same clue touched (g2 move 37: P0's purple 3 was the older purple).
    for (const [focus, note] of notes) {
        const h = state.history[note.historyIndex];
        if (!h || h.type !== 'clue' || focus === order || !h.touched.includes(order) || note.target !== owner)
            continue;
        const promised = liveOptions(state, note);
        if (promised.length !== 1)
            continue; // only a clue that promised exactly one card
        for (const id of promised) {
            if (id.rank <= (state.stacks[id.suit] ?? 0) || !delayMessage(state, note, id))
                continue;
            // The other card must be known to be that suit (a color clue said so), not just a rank match.
            const others = h.touched.filter((x) => x !== focus && state.hands[owner]?.includes(x) &&
                state.knowledge[x].possibleSuits.length === 1 && state.knowledge[x].possibleSuits[0] === id.suit &&
                knowledgeCandidates(state, x, hidden).some((c) => sameId(c.id, id)));
            if (others.length === 1 && others[0] === order && base.some((c) => sameId(c.id, id)))
                CAND_TAG.v = 'promise';
            if (others.length === 1 && others[0] === order && base.some((c) => sameId(c.id, id)))
                return base.filter((c) => sameId(c.id, id));
        }
    }
    // The focus is known now: a play clue on it promised every card up to it. A missing card
    // nobody else holds clued, that only one other card of that same clue could be, is that card
    // (g4: 4 to P3's yellow focus → the other yellow is the yellow 3).
    if (!OFF.has('fpromise') && owner >= 0 && (owner === viewer || hidden.includes(owner)) && state.knowledge[order].clued && base.length > 1) {
        for (const [focus, note] of notes) {
            const h = state.history[note.historyIndex];
            if (!h || h.type !== 'clue' || note.meaning !== 'play' || focus === order || note.target !== owner || !h.touched.includes(order))
                continue;
            if (!state.hands[owner].includes(focus))
                continue;
            const fk = knowledgeCandidates(state, focus, hidden);
            if (fk.length !== 1)
                continue;
            const id = fk[0].id;
            const top = state.stacks[id.suit] ?? 0;
            for (let r = top + 1; r < id.rank; r++) {
                const need = { suit: id.suit, rank: r };
                const held = state.hands.some((hd, q) => q !== owner && !hidden.includes(q) &&
                    hd.some((x) => state.knowledge[x].clued && sameId(state.cards[x], need)));
                if (held)
                    continue;
                const could = h.touched.filter((x) => x !== focus && state.hands[owner].includes(x) &&
                    knowledgeCandidates(state, x, hidden).some((c) => sameId(c.id, need)));
                if (could.length === 1 && could[0] === order && base.some((c) => sameId(c.id, need))) {
                    CAND_TAG.v = 'fpromise';
                    return [{ id: need, weight: 1 }];
                }
            }
        }
    }
    // Seen from the side: a play clue I can see lands on a card that needs one more card first,
    // and no one I can see holds it clued. Prompts come before finesses, so my own clued card is
    // that card (g4: P1's yellow on P3's yellow 4 while P3 also holds the 2 and 3 → P2's 1 is the
    // yellow 1).
    if (!OFF.has('obsprompt') && owner >= 0 && (owner === viewer || hidden.includes(owner)) && state.knowledge[order].clued && base.length > 1 && notes.get(order)?.sameAs === undefined &&
        // Its clue's focus, so good touch holds: dead now is fine if it wasn't dead when clued.
        (!base.some((c) => isTrash(state, c.id)) || (notes.has(order) && !base.some((c) => trashAt(state, c.id, state.history.findIndex((e) => e.type === 'clue' && e.touched.includes(order))))))) {
        const myFirst = state.history.findIndex((h) => h.type === 'clue' && h.touched.includes(order));
        for (const [focus, note] of notes) {
            const h = state.history[note.historyIndex];
            if (!h || h.type !== 'clue' || note.meaning !== 'play' || h.player === owner || note.target === owner || hidden.includes(note.target))
                continue;
            if (note.historyIndex < myFirst || !state.hands[note.target]?.includes(focus))
                continue;
            const id = state.cards[focus];
            const top = state.stacks[id.suit] ?? 0;
            if (id.rank <= top + 1)
                continue;
            const missing = [];
            for (let r = top + 1; r < id.rank; r++) {
                const held = state.hands.some((hd, q) => q !== owner && !hidden.includes(q) &&
                    hd.some((x) => (state.knowledge[x].clued || h.touched.includes(x)) && sameId(state.cards[x], { suit: id.suit, rank: r })));
                if (!held)
                    missing.push(r);
            }
            if (missing.length !== 1 || missing[0] !== top + 1)
                continue;
            // A finesse could fill it instead: every seat between giver and receiver (but me) must
            // have had a turn since and not blind-played (4p seed 201: P0 was finessed for the yellow 2).
            const n = state.hands.length;
            let finessable = false;
            for (let q = (h.player + 1) % n; q !== note.target; q = (q + 1) % n) {
                if (q === owner)
                    continue;
                const acts = state.history.slice(note.historyIndex + 1).filter((e) => e.player === q);
                if (acts.length === 0 || acts.some((e) => e.type === 'play' && !state.knowledge[e.card.order].clued))
                    finessable = true;
            }
            if (finessable)
                continue;
            const need = { suit: id.suit, rank: missing[0] };
            if (!base.some((c) => sameId(c.id, need)))
                continue;
            const mine = state.hands[owner].filter((x) => state.knowledge[x].clued && knowledgeCandidates(state, x, hidden).some((c) => sameId(c.id, need)));
            if (mine.length === 1 && mine[0] === order) {
                CAND_TAG.v = 'obsprompt';
                return [{ id: need, weight: 1 }];
            }
        }
    }
    // A clued chain: a color clue whose every reading is a card already clued elsewhere (or now
    // trash) means the cards come after those. Its touched cards, oldest first, are the next
    // ranks in order: yellow on a 3 and a 4 with the yellow 1 and 2 clued elsewhere.
    if (owner >= 0) {
        const ci = state.history.findIndex((h) => h.type === 'clue' && h.touched.includes(order));
        const h = ci >= 0 ? state.history[ci] : null;
        const note = h && h.type === 'clue' ? [...notes.values()].find((x) => x.historyIndex === ci) : undefined;
        // Not after a bluff: a trash reading is then the answer, not a sign of a chain.
        if (h && h.type === 'clue' && h.clue.kind === 'suit' && note && h.target === owner && (OFF.has('2') || bluffOutcome(state, note) !== 'bluff')) {
            const suit = h.clue.suit;
            // Cards clued elsewhere at the time of the clue: still held, or played/discarded since.
            const heldThen = new Map();
            state.hands.forEach((hd, q) => hd.forEach((x) => heldThen.set(x, q)));
            state.history.forEach((e, i) => { if (e.type !== 'clue' && i > ci)
                heldThen.set(e.card.order, e.player); });
            const cluedElsewhere = (id) => [...heldThen].some(([x, q]) => q !== owner && sameId(state.cards[x], id) &&
                (() => { const f = state.history.findIndex((e) => e.type === 'clue' && e.touched.includes(x)); return f >= 0 && f < ci; })());
            // Judged at the time of the clue: every reading was already clued elsewhere (or trash then).
            const stacksThen = {};
            for (const e of state.history.slice(0, ci))
                if (e.type === 'play' && e.success)
                    stacksThen[e.card.suit] = Math.max(stacksThen[e.card.suit] ?? 0, e.card.rank);
            const live = note.allowed.filter((id) => id.rank > (stacksThen[id.suit] ?? 0) && !cluedElsewhere(id));
            // Only a clue that touched two or more new cards: a single card has no chain to spread over.
            const fresh = h.touched.filter((x) => state.history.findIndex((e) => e.type === 'clue' && e.touched.includes(x)) === ci);
            if (live.length === 0 && note.allowed.some(cluedElsewhere) && fresh.length >= 2) {
                let next = (state.stacks[suit] ?? 0) + 1;
                while (next <= 5 && cluedElsewhere({ suit, rank: next }))
                    next++;
                // The focus is the next card after the chain; the other touched cards come later.
                if (order === h.touched.find((x) => notes.get(x) === note) || notes.get(order) === note) {
                    if (next <= 5 && state.knowledge[order].possibleRanks.includes(next)) {
                        CHAIN_FOCUS.add(order);
                        CAND_TAG.v = 'chain';
                        return [{ id: { suit, rank: next }, weight: 1 }];
                    }
                    const later = base.filter((c) => c.id.suit === suit && c.id.rank > next);
                    if (later.length > 0) {
                        CAND_TAG.v = 'chain-later';
                        return later;
                    }
                }
                else {
                    const later = base.filter((c) => c.id.suit === suit && c.id.rank > next);
                    if (later.length > 0)
                        return later;
                }
            }
        }
    }
    // A chop a trash clue protected is a card worth keeping: a last copy.
    if (owner >= 0 && order === chopOf(state, owner) && chopIsProtected(state, owner)) {
        // A last copy a duplicate discard already placed elsewhere in my hand isn't this one.
        const placed = state.hands[owner].filter((o) => o !== order && !state.knowledge[o].clued)
            .map((o) => duplicateTold(state, owner, o, hidden)).filter((x) => x !== null);
        const key = base.filter((c) => isCritical(state, c.id) && !isTrash(state, c.id) && !placed.some((x) => sameId(x, c.id)));
        if (key.length > 0)
            base = key;
    }
    // Good touch: a clue doesn't land on a copy of a card already clued in a hand the giver could
    // see. Drop identities matching such a card (clued before this one, in a hand I can see).
    if (state.knowledge[order].clued) {
        const firstTouch = (o) => state.history.findIndex((h) => h.type === 'clue' && h.touched.includes(o));
        const mine = firstTouch(order);
        const giver = mine >= 0 ? state.history[mine].player : -1;
        // Cards still in a hand, plus ones played or discarded after my clue (they were in hand then).
        const holderOf = new Map();
        state.hands.forEach((h, q) => h.forEach((o) => holderOf.set(o, q)));
        state.history.forEach((h, i) => { if (h.type !== 'clue' && i > mine)
            holderOf.set(h.card.order, h.player); });
        // The giver's own clued cards count when they know exactly what they are.
        const knownToHolder = (o) => (state.knowledge[o].possibleSuits.length === 1 && state.knowledge[o].possibleRanks.length === 1) ||
            // or they later played it as a known play
            // (but not a card they only knew as "a 1": then they couldn't tell it was this copy when
            // they gave my clue, 4p seed 301 turn 3: P2 clues P3's green 1 while holding a clued 1)
            state.history.some((h) => h.type === 'play' && h.success && h.card.order === o) &&
                (OFF.has('gtgiver') || state.knowledge[o].possibleSuits.length === 1);
        const taken = [...holderOf].filter(([o, q]) => q !== owner && !hidden.includes(q) && (q !== giver || knownToHolder(o)) && o !== order &&
            firstTouch(o) >= 0 && firstTouch(o) < mine).map(([o]) => o);
        // A later clue on a copy elsewhere: its giver saw my clued card and wouldn't duplicate it
        // (g4: P1's purple on P3's purple 3 says P2's other purple isn't the 3). Still-held cards only.
        // Only for a card beside a focus: a focus has its own reading, and givers sometimes duplicate one on purpose.
        if (!OFF.has('gtlater') && mine >= 0 && !notes.has(order))
            for (const [o, q] of holderOf) {
                if (q === owner || hidden.includes(q) || o === order)
                    continue;
                const f = firstTouch(o);
                if (f <= mine)
                    continue;
                // Its focus only: a fix clue may touch a known duplicate beside its focus (4p seed 231).
                // Only a clue on fresh cards: one that re-touches a clued card may be a fix that had to.
                if (notes.get(o)?.historyIndex !== f)
                    continue;
                const fe = state.history[f];
                if (fe.type !== 'clue' || fe.touched.some((x) => firstTouch(x) < f))
                    continue;
                if (state.history[f].player !== owner && !taken.includes(o))
                    taken.push(o);
            }
        // A clued card wasn't trash when it was clued (g4: P2's other purple isn't the dead purple 1).
        // Off the focus a clue may have had to touch a dead card, so there it never makes a known play.
        if (!OFF.has('gttrash') && mine >= 0 && !base.every((c) => trashAt(state, c.id, mine))) {
            const live = base.filter((c) => !trashAt(state, c.id, mine));
            const focus = notes.has(order) && notes.get(order).sameAs === undefined;
            // The focus has its own reading (a trash clue can mean it), so only the cards beside it.
            if (live.length > 0 && !focus && !GT_TRASH_OFF.v && !live.every((c) => isPlayable(state, c.id)))
                base = live;
        }
        // (Not for 1s: opening 1 clues often touch copies on purpose.)
        const good = base.filter((c) => c.id.rank === 1 || !taken.some((o) => sameId(state.cards[o], c.id)));
        if (good.length > 0)
            base = good;
    }
    // Same-clue chain: a color clue touched my card and another of mine I now know exactly, one
    // away from playable. Nobody else holds the missing card clued, so it's this one (g3 move 5:
    // P4's green 3 is known, so the other green from that clue is the green 2).
    if (owner >= 0 && (owner === viewer || hidden.includes(owner)) && state.knowledge[order].clued) {
        for (const h of state.history) {
            if (h.type !== 'clue' || h.target !== owner || h.clue.kind !== 'suit' || !h.touched.includes(order))
                continue;
            // Not when that clue turned out to be a bluff: its new card is then trash or one away (4p seed 201).
            const hi = state.history.indexOf(h);
            const hNote = [...notes.values()].find((x) => x.historyIndex === hi);
            if (!OFF.has('3') && hNote && bluffOutcome(state, hNote) === 'bluff')
                continue;
            for (const f of h.touched) {
                const k = state.knowledge[f];
                if (f === order || !state.hands[owner].includes(f) || k.possibleSuits.length !== 1 || k.possibleRanks.length !== 1)
                    continue;
                const top = state.stacks[k.possibleSuits[0]] ?? 0;
                if (k.possibleRanks[0] !== top + 2)
                    continue;
                const need = { suit: k.possibleSuits[0], rank: (top + 1) };
                // Only when that clue was read as a chain on f: a bridge reading of f's exact card.
                const fNote = notes.get(f), fId = { suit: k.possibleSuits[0], rank: k.possibleRanks[0] };
                if (!fNote || !fNote.allowed.some((a) => sameId(a, fId)) || fId.rank < (fNote.stacksAtClue[fId.suit] ?? 0) + 3)
                    continue;
                const elsewhere = state.hands.some((hd, q) => q !== owner && !hidden.includes(q) &&
                    hd.some((x) => state.knowledge[x].clued && sameId(state.cards[x], need)));
                if (!elsewhere && base.some((c) => sameId(c.id, need))) {
                    CAND_TAG.v = 'sameclue';
                }
                if (!elsewhere && base.some((c) => sameId(c.id, need)))
                    return base.filter((c) => sameId(c.id, need));
            }
        }
    }
    const note = notes.get(order);
    CAND_TAG.v = 'nonote';
    // Good touch: a clued card isn't a duplicate unless something says so, so it isn't a copy of a card
    // that's since been played (Jordan, WR-BBEAG9: P3's purple, clued with the purple 1, is the purple 3,
    // not a second purple 2).
    if (!note && ON.has('gtdup') && state.knowledge[order].clued) { // opt-in (WR_ON=gtdup): more misplays in self-play, see the commit
        const fresh = base.filter((c) => c.id.rank > (state.stacks[c.id.suit] ?? 0));
        if (fresh.length > 0 && fresh.length < base.length) {
            CAND_TAG.v = 'gtdup';
            return fresh;
        }
    }
    if (!note)
        return base;
    if (note.sameAs !== undefined) {
        const gone = state.history.find((h) => h.type !== 'clue' && h.card.order === note.sameAs);
        if (gone && gone.type !== 'clue') {
            const same = base.filter((c) => sameId(c.id, gone.card));
            if (same.length > 0)
                return same;
        }
        return base;
    }
    const narrowed = base.filter((c) => note.allowed.some((a) => sameId(a, c.id)));
    if (narrowed.length === 0)
        return base;
    const options = liveOptions(state, note);
    // A teammate who held the card just below a reading, knew it was playable, and passed it
    // up is saying "that reading is wrong" (g2 move 33: P2 held its purple 2, so P0's leading
    // purple isn't the purple 3).
    const wrong = (id) => delayMessage(state, note, id);
    // The giver couldn't see their own hand: a copy they've played since may have been this very
    // card's twin, so that identity, now dead, stays possible (4p seed 301: P2 clues P3's green 1
    // while holding a clued 1 of its own, plays it, and P3's 1 is the dead copy).
    const giverP = state.history[note.historyIndex]?.player;
    const giverPlayed = (id) => !OFF.has('gtgiver') && state.history.slice(note.historyIndex + 1)
        // 1s only: a clued 1 tells its holder nothing of its suit, where other clued cards usually come
        // with a reading that pins them (g4: P1's clued 2 was read as the green 2).
        .some((h) => h.type === 'play' && h.success && h.player === giverP && sameId(h.card, id) && id.rank === 1 &&
        // A card they already held clued then: they knew they might be doubling it.
        state.history.slice(0, note.historyIndex).some((e) => e.type === 'clue' && e.touched.includes(h.card.order)));
    const live = narrowed.filter((c) => (options.some((a) => sameId(a, c.id)) || giverPlayed(c.id)) && !wrong(c.id));
    CAND_TAG.v = 'live';
    if (live.length > 0)
        return live;
    CAND_TAG.v = 'rest';
    const rest = narrowed.filter((c) => !wrong(c.id));
    if (rest.length > 0)
        return rest;
    const fromClues = base.filter((c) => !wrong(c.id));
    return fromClues.length > 0 ? fromClues : narrowed;
}
/**
 * The delay message: someone other than the receiver held a clued card they knew the suit of,
 * exactly the card below `id`, while it was playable, and took a turn without playing it.
 */
function delayMessage(state, note, id) {
    if (id.rank < 2)
        return false;
    const need = { suit: id.suit, rank: (id.rank - 1) };
    for (let o = 0; o < state.cards.length; o++) {
        const c = state.cards[o];
        const k = state.knowledge[o];
        if (!c || !k || !sameId(c, need) || !k.clued || k.possibleSuits.length !== 1)
            continue;
        const firstClue = state.history.findIndex((h) => h.type === 'clue' && h.touched.includes(o));
        if (firstClue < 0)
            continue;
        const stacks = {};
        let holder = state.hands.findIndex((h) => h.includes(o));
        if (holder < 0)
            holder = null;
        for (let i = 0; i < state.history.length; i++) {
            const h = state.history[i];
            if ((h.type === 'play' || h.type === 'discard') && h.card.order === o) {
                holder = h.player;
                break;
            }
        }
        if (holder === null || holder === note.target)
            continue;
        for (let i = 0; i < state.history.length; i++) {
            const h = state.history[i];
            const playableNow = (stacks[need.suit] ?? 0) === need.rank - 1;
            if (i > note.historyIndex && i > firstClue && h.player === holder && playableNow) {
                if ((h.type === 'play' || h.type === 'discard') && h.card.order === o)
                    break;
                if (h.type !== 'play')
                    return true;
            }
            if (h.type === 'play' && h.success)
                stacks[h.card.suit] = Math.max(stacks[h.card.suit] ?? 0, h.card.rank);
        }
    }
    return false;
}
/**
 * Did the player right before `p` pass up a chance to save this chop card? They had a clue
 * token, the card was already this player's chop then, and they didn't clue this player or
 * do something more urgent (a blind play for a bridge, or a save for someone else).
 */
function notSavedByPrevious(state, p, chop) {
    const n = state.config.numPlayers;
    const i = state.history.length - 1;
    const last = state.history[i];
    if (!last || last.player !== (p - 1 + n) % n)
        return false;
    if (chopAt(state, i, p) !== chop)
        return false;
    // Clue tokens they had: reconstruct from the end (a clue spends one, a discard gains one).
    const tokensBefore = state.clueTokens + (last.type === 'clue' ? 1 : last.type === 'discard' ? -1 : 0) -
        // Finishing a suit wins a clue back too.
        (last.type === 'play' && last.success && last.card.rank === 5 && state.clueTokens > 0 ? 1 : 0);
    if (tokensBefore <= 0)
        return false;
    if (last.type === 'clue' && last.target === p)
        return false;
    if (last.type === 'play' && !state.knowledge[last.card.order].clued)
        return false; // a blind play: busy bridging
    if (last.type === 'clue') {
        // A save for someone else could have been more urgent.
        const tChop = chopAt(state, i, last.target);
        if (tChop !== null && last.touched.includes(tChop))
            return false;
    }
    return true;
}
/** The chop of player p just before history entry i: oldest card not clued by then. */
function chopAt(state, i, p) {
    // Cards p held then: drawn before entry i and not yet played or discarded by then.
    const gone = new Set(state.history.slice(0, i).filter((h) => h.type !== 'clue').map((h) => h.card.order));
    const cluedThen = new Set(state.history.slice(0, i).flatMap((h) => (h.type === 'clue' ? h.touched : [])));
    const drawnAfter = new Set(state.history.slice(i).flatMap((h) => (h.type !== 'clue' && h.drew !== null ? [h.drew] : [])));
    const held = [...state.hands[p], ...state.history.slice(i).filter((h) => h.type !== 'clue' && h.player === p).map((h) => h.card.order)]
        .filter((o) => !gone.has(o) && !drawnAfter.has(o))
        .sort((a, b) => a - b);
    return held.find((o) => !cluedThen.has(o)) ?? null;
}
/**
 * Discard inference: I discarded a card that's still useful, and nobody else holds a
 * copy. Teammates would have clued it otherwise, so another copy is in my own hand.
 */
export function heldByInference(state, p) {
    const out = [];
    state.history.forEach((h, i) => {
        if (h.type !== 'discard' || h.player !== p)
            return;
        const id = { suit: h.card.suit, rank: h.card.rank };
        if (!isPlayable(state, id))
            return; // only a playable card would have been clued to stop the discard
        // The player right before me must have had a clue and spent it elsewhere on a play clue
        // (not a save, which could have been more urgent). Then they chose not to protect my card.
        const prev = state.history[i - 1];
        if (!prev || prev.type !== 'clue' || prev.target === p)
            return;
        if (prev.touched.some((o) => o === chopAt(state, i - 1, prev.target)))
            return;
        if (prev.player !== (p - 1 + state.config.numPlayers) % state.config.numPlayers)
            return;
        if (state.hands.some((hand, q) => q !== p && hand.some((o) => sameId(state.cards[o], id))))
            return;
        // Not if I've since played or discarded another copy myself.
        const later = state.history.slice(i + 1).some((x) => x.player === p && x.type !== 'clue' && sameId(x.card, id));
        // Only cards already in my hand then can be the copy: anything drawn later is newer.
        const before = h.drew ?? Infinity;
        if (!later && !out.some((x) => sameId(x, id)))
            out.push({ ...id, before });
    });
    return out;
}
/** How the bluff seat answered a clue, judged from the public history. */
/**
 * A trash clue's tell: the clue at history index i touched only trash, and the only useful card
 * it could have meant is one unique card. Its receiver could only tell it was trash by seeing
 * that card. Returns that card, or null.
 */
function uniqueTold(state, i) {
    const h = state.history[i];
    if (!h || h.type !== 'clue')
        return null;
    const stacksThen = {};
    for (const e of state.history.slice(0, i))
        if (e.type === 'play' && e.success)
            stacksThen[e.card.suit] = Math.max(stacksThen[e.card.suit] ?? 0, e.card.rank);
    const isTrashThen = (c) => c.rank <= (stacksThen[c.suit] ?? 0);
    if (!h.touched.every((o) => isTrashThen(state.cards[o])))
        return null;
    // Only a trash clue to the very next player (it can't be a bluff on someone else), which the
    // receiver then answered by discarding the card: they read it as trash.
    const n = state.config.numPlayers;
    if (h.target !== (h.player + 1) % n)
        return null;
    const answer = state.history.slice(i + 1).find((e) => e.player === h.target);
    if (!answer || answer.type !== 'discard' || !h.touched.includes(answer.card.order))
        return null;
    const matches = (c) => h.clue.kind === 'rank' ? c.rank === h.clue.rank
        : state.config.rainbowSuits.includes(c.suit) || c.suit === h.clue.suit;
    const useful = [];
    for (const suit of state.config.suits)
        for (let rk = 1; rk <= 5; rk++) {
            const c = { suit, rank: rk };
            if (matches(c) && !isTrashThen(c))
                useful.push(c);
        }
    // Cards already lost to the discard pile are dead, not useful.
    const lost = (c) => state.history.slice(0, i).some((e) => (e.type === 'discard' || (e.type === 'play' && !e.success)) && sameId(e.card, c));
    for (let k = useful.length - 1; k >= 0; k--)
        if (state.config.uniqueSuits.includes(useful[k].suit) && lost(useful[k]))
            useful.splice(k, 1);
    if (useful.length !== 1 || !state.config.uniqueSuits.includes(useful[0].suit))
        return null;
    // If earlier clues already ruled that card out, the receiver needed nothing visible to know.
    if (!h.touched.every((o) => state.knowledge[o].possibleSuits.includes(useful[0].suit) &&
        state.knowledge[o].possibleRanks.includes(useful[0].rank)))
        return null;
    // Only a playable card makes sense as the clue's play reading.
    if (useful[0].rank !== (stacksThen[useful[0].suit] ?? 0) + 1)
        return null;
    return useful[0];
}
/** The newest card player p held, unclued, just before history entry i. */
function newestUncluedAt(state, i, p) {
    const gone = new Set(state.history.slice(0, i).filter((h) => h.type !== 'clue').map((h) => h.card.order));
    const cluedThen = new Set(state.history.slice(0, i).flatMap((h) => (h.type === 'clue' ? h.touched : [])));
    const drawnAfter = new Set(state.history.slice(i).flatMap((h) => (h.type !== 'clue' && h.drew !== null ? [h.drew] : [])));
    const held = [...state.hands[p], ...state.history.slice(i).filter((h) => h.type !== 'clue' && h.player === p).map((h) => h.card.order)]
        .filter((o) => !gone.has(o) && !drawnAfter.has(o) && !cluedThen.has(o));
    return held.length ? Math.max(...held) : null;
}
/**
 * Duplicate discard: did a teammate discard a clued, still-needed, not-yet-playable card while
 * `order` was `owner`'s newest unclued card, with no other copy visible to the owner? Then the
 * teammate saw the copy there. Returns that card, or null.
 */
function duplicateTold(state, owner, order, hidden) {
    for (let i = state.history.length - 1; i >= 0; i--) {
        const h = state.history[i];
        if (h.type !== 'discard' || h.player === owner || !state.knowledge[h.card.order].clued)
            continue;
        const id = { suit: h.card.suit, rank: h.card.rank };
        const stacksThen = {};
        for (const e of state.history.slice(0, i))
            if (e.type === 'play' && e.success)
                stacksThen[e.card.suit] = Math.max(stacksThen[e.card.suit] ?? 0, e.card.rank);
        if (id.rank <= (stacksThen[id.suit] ?? 0) + 1)
            continue; // trash or playable (gentleman's)
        if (isTrash(state, id) || newestUncluedAt(state, i, owner) !== order)
            continue;
        // A forced discard says nothing: with every card clued, they had no chop to throw instead
        // (5p rainbow seed 252: P3's blue 3, read by P0 as "your newest is the blue 3").
        if (!OFF.has('forcedsarc') && handAt(state, i, h.player).every((o) => state.history.slice(0, i).some((e) => e.type === 'clue' && e.touched.includes(o))))
            continue;
        const seen = state.hands.some((hd, q) => q !== owner && !hidden.includes(q) && hd.some((o) => sameId(state.cards[o], id)));
        if (seen)
            continue;
        return id;
    }
    return null;
}
/**
 * A gentleman's discard: the discard at history index i threw away a card its owner knew
 * exactly (from clues), which was playable then. A known play is only discarded to tell the
 * teammate holding another copy as their newest card to blind-play it. Returns that card, or null.
 */
export function gentlemanTold(state, i) {
    const h = state.history[i];
    if (!h || h.type !== 'discard')
        return null;
    const k = state.knowledge[h.card.order];
    if (!k.clued || k.possibleSuits.length !== 1 || k.possibleRanks.length !== 1)
        return null;
    const stacksThen = {};
    for (const e of state.history.slice(0, i))
        if (e.type === 'play' && e.success)
            stacksThen[e.card.suit] = Math.max(stacksThen[e.card.suit] ?? 0, e.card.rank);
    const id = { suit: k.possibleSuits[0], rank: k.possibleRanks[0] };
    return id.rank === (stacksThen[id.suit] ?? 0) + 1 ? id : null;
}
// ---------------------------------------------------------------- positional discards
/** Cards player p held just before history entry i, newest first (slot 1 = index 0). */
function handAt(state, i, p) {
    const gone = new Set(state.history.slice(0, i).filter((h) => h.type !== 'clue').map((h) => h.card.order));
    const drawnAfter = new Set(state.history.slice(i).flatMap((h) => (h.type !== 'clue' && h.drew !== null ? [h.drew] : [])));
    return [...state.hands[p], ...state.history.slice(i).filter((h) => h.type !== 'clue' && h.player === p).map((h) => h.card.order)]
        .filter((o) => !gone.has(o) && !drawnAfter.has(o))
        .sort((a, b) => b - a);
}
/** Endgame: at most this many cards left in the deck before the discard. */
const positionalDeck = (state) => state.config.numPlayers + 1;
const POS_BUSY = { v: false };
/** Stacks once the plays that clues already set up are made: each suit climbs through clued
 *  copies of its next card in hands the viewer can see. */
function stacksAfterClued(state, i, hidden) {
    const st = {};
    for (const e of state.history.slice(0, i))
        if (e.type === 'play' && e.success)
            st[e.card.suit] = Math.max(st[e.card.suit] ?? 0, e.card.rank);
    const cluedThen = new Set(state.history.slice(0, i).flatMap((h) => (h.type === 'clue' ? h.touched : [])));
    // A hidden hand's clued card counts once its holder knows it exactly (g4: P2's rainbow 4).
    const known = (o) => {
        const k = state.knowledge[o];
        if (k.possibleSuits.length === 1 && k.possibleRanks.length === 1)
            return { suit: k.possibleSuits[0], rank: k.possibleRanks[0] };
        if (POS_BUSY.v || LOOKAHEAD_DEPTH > 0)
            return null;
        // Or a convention pins it for its holder (read as of now, while it's still held).
        const q = state.hands.findIndex((h) => h.includes(o));
        if (q < 0)
            return null;
        const prevV = VIEWER, prevC = COMMITTED;
        POS_BUSY.v = true;
        try {
            const c = cardCandidates(state, o, q, receiverNotes(state, q), [q]);
            return c.length === 1 ? c[0].id : null;
        }
        finally {
            POS_BUSY.v = false;
            VIEWER = prevV;
            COMMITTED = prevC;
        }
    };
    const clued = state.hands.flatMap((_, q) => handAt(state, i, q).filter((o) => cluedThen.has(o))
        .flatMap((o) => { const c = hidden.includes(q) ? known(o) : state.cards[o]; return c ? [c] : []; }));
    for (let grew = true; grew;) {
        grew = false;
        for (const c of clued)
            if (c.rank === (st[c.suit] ?? 0) + 1) {
                st[c.suit] = c.rank;
                grew = true;
            }
    }
    return st;
}
/**
 * A positional discard (endgame): a player throws away a card that isn't their natural discard
 * (their chop, or known trash ahead of a chop that might be useful). It tells the one teammate
 * whose card in that same slot will play (now, or after the plays clues set up) to play it; the
 * signal follows that card if it shifts slots later (g4: P0 discarded slot 1 for P1's rainbow 5).
 * Returns the discarded slot (0 = newest), or null if the discard is ordinary.
 */
export function positionalSlot(state, i) {
    const h = state.history[i];
    if (!h || h.type !== 'discard' || OFF.has('positional'))
        return null;
    const deckBefore = state.drawPile.length + state.history.slice(i).filter((e) => e.type !== 'clue' && e.drew !== null).length;
    if (deckBefore > positionalDeck(state))
        return null;
    const o = h.card.order;
    if (state.knowledge[o].clued || gentlemanTold(state, i) !== null)
        return null;
    const chop = chopAt(state, i, h.player);
    if (chop === null || chop === o)
        return null;
    // Known trash may go ahead of a chop that could still be useful: that's an ordinary discard.
    const deadThen = (x) => {
        const k = state.knowledge[x];
        return k.possibleSuits.every((suit) => k.possibleRanks.every((rank) => trashAt(state, { suit, rank }, i)));
    };
    if (deadThen(o) && !deadThen(chop))
        return null;
    const slot = handAt(state, i, h.player).indexOf(o);
    return slot >= 0 ? slot : null;
}
/** Will this card play now or after the plays clues have set up (as of history entry i)? */
function playsSoon(st, c, _state) {
    // Judged against the stacks at the discard: a card played since then still counted.
    return c.rank === (st[c.suit] ?? 0) + 1;
}
/**
 * Which card the positional discard at history entry i points at, as `viewer` reads it (they
 * can't see the hands in `hidden`): the one visible teammate's card in that slot that plays
 * soon, or, if none of theirs does, the viewer's own card in that slot. Null if ambiguous.
 */
function positionalTarget(state, i, viewer, hidden) {
    const slot = positionalSlot(state, i);
    if (slot === null)
        return null;
    const by = state.history[i].player;
    const st = stacksAfterClued(state, i, hidden);
    // Clued as of the discard: a clue given since doesn't change what it pointed at.
    const cluedThen = new Set(state.history.slice(0, i).flatMap((h) => (h.type === 'clue' ? h.touched : [])));
    const hits = [];
    for (let q = 0; q < state.config.numPlayers; q++) {
        if (q === by || hidden.includes(q))
            continue;
        const x = handAt(state, i, q)[slot];
        if (x !== undefined && !cluedThen.has(x) && playsSoon(st, state.cards[x], state))
            hits.push(x);
    }
    if (hits.length === 1)
        return hits[0];
    if (hits.length > 1 || viewer === by)
        return null;
    const mine = handAt(state, i, viewer)[slot];
    return mine !== undefined && !cluedThen.has(mine) ? mine : null;
}
/** Cards still in hand that positional discards point at, as `viewer` reads them. */
const POS_CACHE = new WeakMap();
function positionalMarks(state, viewer, hidden) {
    if (OFF.has('positional') || state.drawPile.length > positionalDeck(state))
        return new Map();
    const key = `${viewer}:${[...hidden].sort().join(',')}`;
    let byKey = POS_CACHE.get(state);
    if (!byKey) {
        byKey = new Map();
        POS_CACHE.set(state, byKey);
    }
    const hit = byKey.get(key);
    if (hit)
        return hit;
    const out = new Map();
    const held = new Set(state.hands.flat());
    for (let i = 0; i < state.history.length; i++) {
        const x = positionalTarget(state, i, viewer, hidden);
        if (x !== null && held.has(x) && !out.has(x))
            out.set(x, i);
    }
    byKey.set(key, out);
    return out;
}
/** A player's notes for a position, computed once per position (globals restored by the caller). */
const NOTES_CACHE = new WeakMap();
function receiverNotes(state, p) {
    let byPlayer = NOTES_CACHE.get(state);
    if (!byPlayer) {
        byPlayer = new Map();
        NOTES_CACHE.set(state, byPlayer);
    }
    let notes = byPlayer.get(p);
    if (!notes) {
        notes = analyzeGame(state, p);
        byPlayer.set(p, notes);
    }
    return notes;
}
/** Unclued cards a gentleman's discard has asked their holder to blind-play. */
function gentlemanCards(state) {
    const out = new Set();
    for (let i = 0; i < state.history.length; i++) {
        const u = gentlemanTold(state, i);
        if (u === null || !isPlayable(state, u))
            continue;
        for (let q = 0; q < state.config.numPlayers; q++) {
            if (q === VIEWER)
                continue;
            // Only their newest unclued card then: that's the card they'll blind-play. A copy further
            // back isn't on its way; their newest will be played as it instead (3p seed 5010 turn 21).
            const newest = OFF.has('gdnewest') ? null : handAt(state, i, q).find((x) => !state.knowledge[x].clued && !state.history.slice(0, i).some((e) => e.type === 'clue' && e.touched.includes(x)));
            for (const x of state.hands[q])
                if (!state.knowledge[x].clued && sameId(state.cards[x], u) && (newest === null || x === newest))
                    out.add(x);
        }
    }
    return out;
}
/**
 * Was player p's current chop protected by a trash clue: one that touched only trash, given
 * while this card was already their chop, which they then discarded? They know it matters.
 */
/** Clue tokens in the bank just before history entry i. */
function cluesBefore(state, i) {
    let t = state.config.maxClueTokens;
    for (const e of state.history.slice(0, i)) {
        if (e.type === 'clue')
            t--;
        else if (e.type === 'discard')
            t = Math.min(state.config.maxClueTokens, t + 1);
        else if (e.success && e.card.rank === 5)
            t = Math.min(state.config.maxClueTokens, t + 1);
    }
    return t;
}
/**
 * Scream discard: with no clue in the bank, a player throws away a card that isn't their natural
 * discard (their chop, or known trash ahead of a chop that could be useful), and not a gentleman's,
 * sarcastic or endgame positional discard. It tells the next player their chop is worth keeping:
 * they chop-move it (treat it as saved and discard their next oldest card instead).
 */
export function isScream(state, i) {
    const h = state.history[i];
    if (!h || h.type !== 'discard' || OFF.has('scream') || state.config.numPlayers <= 2)
        return false;
    if (cluesBefore(state, i) !== 0)
        return false;
    const deckBefore = state.drawPile.length + state.history.slice(i).filter((e) => e.type !== 'clue' && e.drew !== null).length;
    if (deckBefore <= positionalDeck(state))
        return false; // the endgame reads it as positional
    const o = h.card.order;
    let chop = chopAt(state, i, h.player);
    if (chop === null || chop === o)
        return false;
    // A chop already moved (a trash clue or an earlier scream protected it): the natural discard is
    // the next oldest unclued card.
    if (chopMovedAt(state, i, h.player, chop)) {
        const cluedThen = new Set(state.history.slice(0, i).flatMap((e) => (e.type === 'clue' ? e.touched : [])));
        const next = handAt(state, i, h.player).filter((x) => x !== chop && !cluedThen.has(x)).at(-1) ?? null;
        if (next === null || next === o)
            return false;
        chop = next;
    }
    const k = state.knowledge[o];
    const deadThen = (x) => {
        const kx = state.knowledge[x];
        return kx.possibleSuits.every((suit) => kx.possibleRanks.every((rank) => trashAt(state, { suit, rank }, i)));
    };
    if (k.clued) {
        // A clued card: only a known play thrown away (that isn't a gentleman's discard) screams.
        if (gentlemanTold(state, i) !== null || k.possibleSuits.length !== 1 || k.possibleRanks.length !== 1)
            return false;
        const stacksThen = {};
        for (const e of state.history.slice(0, i))
            if (e.type === 'play' && e.success)
                stacksThen[e.card.suit] = Math.max(stacksThen[e.card.suit] ?? 0, e.card.rank);
        return k.possibleRanks[0] === (stacksThen[k.possibleSuits[0]] ?? 0) + 1;
    }
    return !(deadThen(o) && !deadThen(chop));
}
/** Was player p's chop (as of history entry i) protected by then: a trash clue they answered, or a scream? */
function chopMovedAt(state, i, p, chop) {
    const n = state.config.numPlayers;
    return state.history.slice(0, i).some((h, j) => {
        if (chopAt(state, j, p) !== chop)
            return false;
        if (h.type === 'discard')
            return h.player === (p - 1 + n) % n && isScream(state, j);
        if (h.type !== 'clue' || h.target !== p || h.touched.includes(chop))
            return false;
        const stacksThen = {};
        for (const e of state.history.slice(0, j))
            if (e.type === 'play' && e.success)
                stacksThen[e.card.suit] = Math.max(stacksThen[e.card.suit] ?? 0, e.card.rank);
        if (!h.touched.every((x) => state.cards[x].rank <= (stacksThen[state.cards[x].suit] ?? 0)))
            return false;
        const answer = state.history.slice(j + 1, i).find((e) => e.player === p);
        return !!answer && answer.type === 'discard' && h.touched.includes(answer.card.order);
    });
}
/** The card a scream discard asked the next player to keep, if it's still their chop. */
function screamedChop(state, p) {
    const chop = chopOf(state, p);
    if (chop === null)
        return false;
    const n = state.config.numPlayers;
    return state.history.some((h, i) => h.type === 'discard' && h.player === (p - 1 + n) % n && chopAt(state, i, p) === chop && isScream(state, i));
}
export function chopIsProtected(state, p) {
    const chop = chopOf(state, p);
    if (chop === null || state.config.numPlayers <= 2)
        return false;
    return state.history.some((h, i) => {
        if (h.type !== 'clue' || h.target !== p)
            return false;
        if (chopAt(state, i, p) !== chop || h.touched.includes(chop))
            return false;
        const stacksThen = {};
        for (const e of state.history.slice(0, i))
            if (e.type === 'play' && e.success)
                stacksThen[e.card.suit] = Math.max(stacksThen[e.card.suit] ?? 0, e.card.rank);
        if (!h.touched.every((o) => state.cards[o].rank <= (stacksThen[state.cards[o].suit] ?? 0)))
            return false;
        const answer = state.history.slice(i + 1).find((e) => e.player === p);
        return !!answer && answer.type === 'discard' && h.touched.includes(answer.card.order);
    });
}
export function bluffOutcome(state, note, actual) {
    const seat = note.bluffSeat;
    if (seat === null)
        return null;
    const first = state.history.slice(note.historyIndex + 1).find((h) => h.player === seat);
    if (!first)
        return 'pending';
    if (first.type !== 'play' || first.card.order !== note.newestAtClue[seat] || !first.success)
        return 'declined';
    const card = first.card;
    // A blind play an earlier trash clue already called for answers that clue, not this one.
    for (let i = 0; i < note.historyIndex; i++) {
        const u = uniqueTold(state, i);
        if (u !== null && sameId(u, card))
            return 'declined';
    }
    // A blind play an earlier clue to the seat itself called for (a self-finesse: their newest card
    // then, one below a card that clue touched) answers that clue, not this one (4p seed 4004: P1's
    // purple 2 for P3's 3 clue isn't P2's bluff on P0's green clue).
    if (!OFF.has('selfans'))
        for (let i = 0; i < note.historyIndex; i++) {
            const e = state.history[i];
            if (e.type !== 'clue' || e.target !== seat || handAt(state, i, seat)[0] !== card.order)
                continue;
            if (e.touched.some((x) => state.cards[x].suit === card.suit && state.cards[x].rank === card.rank + 1))
                return 'declined';
        }
    // Someone who can see the clued card judges by the real card.
    if (actual)
        return actual.suit === card.suit && actual.rank > card.rank ? 'connected' : 'bluff';
    return note.allowed.some((id) => id.suit === card.suit && id.rank > card.rank) ? 'connected' : 'bluff';
}
/**
 * The options on a convention note that the game since the clue still allows.
 *  - After a bluff, only the one-away options remain.
 *  - A card waiting on a bridge stays possible while the bridge can still come:
 *    the bridge card is clued somewhere, or its holder hasn't acted since it
 *    became needed (wait and see). Once they act without playing it, it wasn't
 *    a bridge.
 *  - A play-clued card is never one that has since been played.
 */
export function liveOptions(state, note) {
    if (note.unclear)
        return note.allowed;
    if (note.selfBridge) {
        const above = note.allowed.filter((id) => id.rank > (state.stacks[id.suit] ?? 0));
        const own = note.newestAtClue[note.target];
        const blind = state.history.slice(note.historyIndex + 1)
            .find((h) => h.type === 'play' && h.player === note.target && h.card.order === own);
        if (blind && blind.type === 'play' && blind.success) {
            const suit = above.filter((id) => id.suit === blind.card.suit);
            if (suit.length > 0)
                return suit;
        }
        return above;
    }
    const outcome = bluffOutcome(state, note);
    // The seat's blind play connected: it was a bridge, not a bluff, so bluff-only readings go.
    // Or they didn't blind-play for it at all: no bluff, so the bluff-only readings go too.
    if ((outcome === 'connected' || (outcome === 'declined')) && note.bluffOnly.length > 0) {
        const rest = note.allowed.filter((id) => !note.bluffOnly.some((b) => sameId(b, id)));
        if (rest.length > 0)
            note = { ...note, allowed: rest };
    }
    if (outcome === 'bluff') {
        // A bluff lands on a card one away from playable; a trash reading is only the fallback
        // (g4: P3's purple to P2 bluffed P0, so the focus is the purple 4, not the dead purple 1).
        const strict = OFF.has('bluff1') ? [] : note.allowed.filter((id) => id.rank === (note.stacksAtClue[id.suit] ?? 0) + 2);
        if (strict.length > 0)
            return strict;
        const oneAway = note.allowed.filter((id) => id.rank === (note.stacksAtClue[id.suit] ?? 0) + 2 || id.rank <= (note.stacksAtClue[id.suit] ?? 0));
        if (oneAway.length > 0)
            return oneAway;
    }
    return note.allowed.filter((id) => {
        const top = state.stacks[id.suit] ?? 0;
        if (id.rank === top + 1)
            return true; // playable now
        // A convention-clued card is never one that's since been played: a play option is used up,
        // and a saved card was the last copy, so nobody else could have played it.
        if (id.rank <= top)
            return false;
        if (isSave(state, note.meaning, note.clue, id))
            return true; // saved, not waiting on anything
        // Waiting on the next card of its suit. When did that card become needed?
        let since = note.historyIndex;
        state.history.forEach((h, i) => {
            if (i > note.historyIndex && h.type === 'play' && h.success && h.card.suit === id.suit)
                since = i;
        });
        // A turn spent blind-playing for another bridge doesn't count as passing on this one:
        // chains can stack, and the holder gets to this one when they're free.
        // Playing a clued card that could have been the missing one doesn't count either: once it
        // turns out to be something else, the holder knows the bridge is their newest card.
        const couldBe = (o) => {
            const k = state.knowledge[o];
            return k.possibleSuits.includes(needed.suit) && k.possibleRanks.includes(needed.rank);
        };
        const actedSince = (p) => state.history.slice(since + 1).some((h) => h.player === p && !(h.type === 'play' && (!state.knowledge[h.card.order].clued || couldBe(h.card.order))));
        const needed = { suit: id.suit, rank: (top + 1) };
        let blindSource = false;
        // The receiver's own clued cards may be the bridge: they play those first.
        const ownCard = note.ownClued.some((x) => state.hands[note.target].includes(x) && knowledgeCandidates(state, x, [note.target]).some((c) => sameId(c.id, needed)));
        if (ownCard)
            return true;
        for (let p = 0; p < state.config.numPlayers; p++) {
            if (p === note.target || p === note.giver)
                continue;
            for (const o of state.hands[p]) {
                if (!cardIs(state, p, o, needed))
                    continue;
                if (state.knowledge[o].clued)
                    return true; // a clued bridge card will be played
                if (o === note.newestAtClue[p]) {
                    if (!actedSince(p))
                        return true; // reverse: wait and see if they bridge
                    blindSource = true;
                }
            }
        }
        if (blindSource)
            return false; // they had their turn and didn't bridge
        // No bridge in sight: only a bluff still to come explains this option.
        return outcome === 'pending' && id.rank === (note.stacksAtClue[id.suit] ?? 0) + 2;
    });
}
/** True if a card in a hand would be played next by its holder: it is clued, or is their newest unclued card. */
/** How many turns ago this card was drawn (the starting hand counts from turn 0). */
function turnsHeld(state, order) {
    const i = state.history.findIndex((h) => h.type !== 'clue' && h.drew === order);
    return i < 0 ? state.history.length : state.history.length - (i + 1);
}
/**
 * Cards already promised as blind plays for earlier bridges that haven't happened yet.
 * Set while reading clues and scoring moves: a player's next bridge then comes from
 * their newest card that isn't already promised (stacked chains).
 */
let COMMITTED = new Set();
/** Guards the one-step lookahead in recommend() against recursion. */
let LOOKAHEAD_DEPTH = 0;
/** Cards read as the focus of a clued chain (their reading can be wrong: see the fix pass). */
const CHAIN_FOCUS = new Set();
/**
 * Whose point of view the readings are worked out from. That player can't see their own
 * cards, so wherever a reading would depend on one of them, it only counts as possible.
 */
let VIEWER = null;
/**
 * Experimental "ladder" convention (off by default): a play clue on a card two or more away
 * that nothing visible can bridge asks every player from the giver's left through the receiver
 * to blind-play their newest unclued card, in turn. The giver, who sees those cards, only gives
 * it when each of them is playable as the stacks grow.
 */
let LADDER = globalThis.process?.env?.WR_LADDER === '1';
export function setLadder(on) { LADDER = on; }
/** Is card `o` (held by `owner`) the card `id`, as far as the current viewer can tell? */
function cardIs(state, owner, o, id) {
    if (owner === VIEWER)
        return knowledgeCandidates(state, o, [owner]).some((c) => sameId(c.id, id));
    return sameId(state.cards[o], id);
}
/** The newest unclued card not already promised as a blind play. */
export function bridgeSlot(state, player) {
    return state.hands[player].find((o) => !state.knowledge[o].clued && !COMMITTED.has(o)) ?? null;
}
/**
 * Did a blind play strike since this clue? Then the clue was a mistake (or misread), and
 * everyone can see it: nobody else blind-plays for it.
 */
export function bridgeFailed(state, note) {
    return state.history.slice(note.historyIndex + 1).some((h) => h.type === 'play' && !h.success && !state.knowledge[h.card.order].clued);
}
/** Which unclued cards are promised as blind plays for pending bridges. */
export function committedCards(state, notes) {
    const out = gentlemanCards(state);
    // A trash clue's tell promises the unique card it points at: its holder will play it.
    for (let i = 0; i < state.history.length; i++) {
        const u = uniqueTold(state, i);
        if (u === null || !isPlayable(state, u))
            continue;
        for (let q = 0; q < state.config.numPlayers; q++) {
            if (q === VIEWER)
                continue;
            for (const x of state.hands[q])
                if (!state.knowledge[x].clued && sameId(state.cards[x], u))
                    out.add(x);
        }
    }
    for (const [o, note] of notes) {
        if (note.unclear || note.sameAs !== undefined)
            continue;
        if (!state.hands[note.target].includes(o))
            continue;
        if (bluffOutcome(state, note, note.target === VIEWER ? undefined : state.cards[o]) === 'bluff')
            continue; // it was a bluff: nothing is owed
        // What the clued card could be: the real card, unless it's in the viewer's own hand.
        const waitings = note.target === VIEWER ? liveOptions(state, note) : note.allowed.some((a) => sameId(a, state.cards[o])) ? [state.cards[o]] : [];
        for (const waiting of waitings) {
            if (isSave(state, note.meaning, note.clue, waiting))
                continue; // a saved card waits on nobody
            const top = state.stacks[waiting.suit] ?? 0;
            for (let q = 0; q < state.config.numPlayers; q++) {
                const x = note.newestAtClue[q];
                // The receiver's newest counts when I can see it's the needed card (a visible self-bridge).
                const visibleSelf = q === note.target && q !== VIEWER && x != null &&
                    state.cards[x].suit === waiting.suit && state.cards[x].rank === top + 1;
                if (q === note.giver || (q === note.target && !note.selfBridge && !visibleSelf))
                    continue;
                if (x === null || x === undefined || !state.hands[q].includes(x) || state.knowledge[x].clued)
                    continue;
                for (let rk = top + 1; rk < waiting.rank; rk++) {
                    const id = { suit: waiting.suit, rank: rk };
                    if (!cardIs(state, q, x, id))
                        continue;
                    // A clued card in the same hand that can be the missing card bridges it instead.
                    if (state.hands[q].some((y) => y !== x && state.knowledge[y].clued && cardIs(state, q, y, id)))
                        continue;
                    // My own card only counts as promised if nobody else visibly holds what's needed.
                    if (q === VIEWER && state.hands.some((h, p) => p !== q && p !== note.giver && h.some((y) => sameId(state.cards[y], id))))
                        continue;
                    out.add(x);
                    break;
                }
            }
        }
    }
    return out;
}
function isBridgeSource(state, player, order) {
    if (state.knowledge[order].clued)
        return true;
    // A bridge slot behind two or more promised cards is too deep for teammates to agree on
    // (5p rainbow seed 201: P0's blue 3 behind two promised blind plays; P1 bridged instead).
    if (bridgeSlot(state, player) === order) {
        const skipped = state.hands[player].filter((o) => o > order && !state.knowledge[o].clued).length;
        return OFF.has('4') || skipped <= 1;
    }
    return layerSlot(state, player) === order;
}
/**
 * After a blind play, a player's next layer: the newest unclued card older than the card they
 * blind-played (g3: P1 blind-played the blue 1, so the blue 2 behind it is their next layer).
 */
function layerSlot(state, player) {
    for (let i = state.history.length - 1; i >= 0; i--) {
        const h = state.history[i];
        if (h.type === 'clue' || h.player !== player)
            continue;
        if (h.type !== 'play' || !h.success || state.knowledge[h.card.order].clued)
            return null;
        const older = state.hands[player].filter((o) => o < h.card.order && !state.knowledge[o].clued && !COMMITTED.has(o));
        return older.length ? Math.max(...older) : null;
    }
    return null;
}
/**
 * The card is not playable yet, but every missing card below it sits in the hand
 * of someone other than `exclude`, as a clued card or their newest unclued card.
 */
export function isBridgeable(state, id, exclude) {
    const top = state.stacks[id.suit] ?? 0;
    if (id.rank <= top + 1)
        return false;
    // Rule B: each missing card comes from a different player.
    const used = new Set();
    for (let r = top + 1; r < id.rank; r++) {
        const p = state.hands.findIndex((hand, q) => !exclude.includes(q) && !used.has(q) &&
            hand.some((o) => cardIs(state, q, o, { suit: id.suit, rank: r }) && isBridgeSource(state, q, o) &&
                // A blind play from the newest slot won't come if one of their clued cards could be
                // the missing card: they'd wait on that one instead (5p rainbow seed 207).
                (OFF.has('5') || state.knowledge[o].clued || !hand.some((x) => x !== o && state.knowledge[x].clued &&
                    knowledgeCandidates(state, x, [q]).some((c) => sameId(c.id, { suit: id.suit, rank: r }))))));
        if (p < 0)
            return false;
        used.add(p);
    }
    return true;
}
/**
 * Chain bridge: the missing cards come from a mix of sources, each card used once: other
 * players' clued cards and newest unclued card (several from one player is fine), then the
 * receiver's own clued cards. g2 move 52: rainbow to P2's 4 = P1's newest (1), P1's clued
 * rainbow (2), P2's clued rainbow (3).
 */
function isChainBridgeable(state, id, giver, target, except, sameTouch = false, focusOrder = -1, actual = false) {
    const top = state.stacks[id.suit] ?? 0;
    if (id.rank <= top + 2)
        return false;
    const used = new Set();
    let own = false, blind = false, sameUsed = false;
    for (let r = top + 1; r < id.rank; r++) {
        const want = { suit: id.suit, rank: r };
        let found;
        for (let q = 0; q < state.config.numPlayers && found === undefined; q++) {
            if (q === giver || q === target)
                continue;
            found = state.hands[q].find((o) => !used.has(o) && cardIs(state, q, o, want) && isBridgeSource(state, q, o));
        }
        if (found === undefined) {
            found = state.hands[target].find((o) => !used.has(o) && (!except.includes(o) || sameTouch) && state.knowledge[o].clued && o !== focusOrder &&
                // Its colour is pinned down, or it was touched by this same colour clue (rainbow: a green
                // clue also touches rainbows, g3 move 1).
                (knowledgeCandidates(state, o, [target]).every((c) => c.id.suit === want.suit) || (sameTouch && except.includes(o) && !OFF.has('same'))) &&
                // The giver sees the receiver's cards: check the real one, not what the receiver knows.
                (actual ? sameId(state.cards[o], want) : knowledgeCandidates(state, o, [target]).some((c) => sameId(c.id, want))));
        }
        if (found === undefined)
            return false;
        if (state.hands[target].includes(found))
            own = true;
        else if (found === bridgeSlot(state, (giver + 1) % state.config.numPlayers))
            blind = true;
        if (except.includes(found))
            sameUsed = true;
        used.add(found);
    }
    // A same-clue card only joins a chain started by the next player's blind play (g3 move 1:
    // green to P4's green 3 and green 2, P1's newest is the green 1).
    return own && (!sameUsed || blind);
}
/**
 * Layered bridge: one player's newest unclued cards, newest first, are every missing card in
 * order (g3 move 15: blue to P3's blue 3; P1's two newest are the blue 1 and blue 2).
 */
function isLayeredBridgeable(state, id, exclude, visibleOnly = false) {
    const top = state.stacks[id.suit] ?? 0;
    const need = id.rank - top - 1;
    if (need < 2)
        return false;
    // Only when nobody else visibly holds the first missing card: then it must be a layer.
    const first = { suit: id.suit, rank: (top + 1) };
    return state.hands.some((hand, q) => {
        // A number clue doesn't name the suit: layers in a hand the reader can't see would explain a
        // number of almost any suit, so only a visible hand counts (the self-bridge test).
        if (exclude.includes(q) || (visibleOnly && q === VIEWER))
            return false;
        // (Nor any later missing card: then the chain isn't all one player's layers.)
        if (state.hands.some((h2, q2) => q2 !== q && q2 !== VIEWER && h2.some((o) => {
            const c = state.cards[o];
            return c.suit === id.suit && c.rank >= first.rank && c.rank < id.rank;
        })))
            return false;
        const unclued = hand.filter((o) => !state.knowledge[o].clued && !COMMITTED.has(o));
        if (unclued.length < need)
            return false;
        for (let r = 0; r < need; r++)
            if (!cardIs(state, q, unclued[r], { suit: id.suit, rank: (top + 1 + r) }))
                return false;
        return true;
    });
}
/**
 * Own bridge: every missing card can come from the receiver's own clued cards,
 * which they'll play anyway. With `actual`, check the real cards (the giver's
 * view); otherwise check what the receiver thinks those cards might be.
 */
export function isOwnBridgeable(state, id, target, actual, except = []) {
    const top = state.stacks[id.suit] ?? 0;
    if (id.rank <= top + 1)
        return false;
    const used = new Set();
    for (let r = top + 1; r < id.rank; r++) {
        const want = { suit: id.suit, rank: r };
        const o = state.hands[target].find((x) => !used.has(x) &&
            !except.includes(x) &&
            state.knowledge[x].clued &&
            (actual ? cardIs(state, target, x, want) : knowledgeCandidates(state, x, [target]).some((c) => sameId(c.id, want))));
        if (o === undefined)
            return false;
        used.add(o);
    }
    return true;
}
/**
 * Self-bridge: the next card of the suit must come from the receiver's own newest
 * card (one blind play), and every card after it from other players' bridge spots.
 */
export function isSelfBridgeable(state, id, exclude) {
    const top = state.stacks[id.suit] ?? 0;
    if (id.rank <= top + 1)
        return false;
    const used = new Set();
    for (let r = top + 2; r < id.rank; r++) {
        const p = state.hands.findIndex((hand, q) => !exclude.includes(q) && !used.has(q) &&
            hand.some((o) => cardIs(state, q, o, { suit: id.suit, rank: r }) && isBridgeSource(state, q, o)));
        if (p < 0)
            return false;
        used.add(p);
    }
    return true;
}
/**
 * Tail self-bridge (g4 move 7: 5 to P0's green 5): every missing card but the last comes from
 * other hands (a clued card, or a newest card, one player may give both), and the last one is
 * the receiver's own newest unclued card, played once the stack reaches it.
 */
export function isTailSelfBridgeable(state, id, giver, target) {
    if (OFF.has('tail'))
        return false;
    const top = state.stacks[id.suit] ?? 0;
    if (id.rank < top + 3)
        return false; // one gap is an ordinary self-bridge
    const self = bridgeSlot(state, target);
    if (self === null || !cardIs(state, target, self, { suit: id.suit, rank: (id.rank - 1) }))
        return false;
    const used = new Set([self]);
    let anchored = false;
    for (let r = top + 1; r < id.rank - 1; r++) {
        const want = { suit: id.suit, rank: r };
        let found;
        for (let q = 0; q < state.config.numPlayers && found === undefined; q++) {
            if (q === giver || q === target)
                continue;
            // A clued copy, or the player's newest unclued cards in order (their next layer).
            const unclued = state.hands[q].filter((o) => !state.knowledge[o].clued && !used.has(o));
            found = state.hands[q].find((o) => !used.has(o) && state.knowledge[o].clued && cardIs(state, q, o, want)) ??
                (unclued[0] !== undefined && cardIs(state, q, unclued[0], want) ? unclued[0] : undefined);
        }
        if (found === undefined)
            return false;
        if (state.knowledge[found].clued)
            anchored = true;
        used.add(found);
    }
    // At least one link is a card already clued elsewhere (g4: P1's green 2): blind plays alone
    // read as a bluff or a plain bridge first.
    return anchored;
}
/**
 * Is this card expected to come out as a bridge for an earlier clue? It's the next
 * missing card for some clued card, unclued, and sits where the bridge would come from.
 */
function comingAsBridge(state, notes, order) {
    const card = state.cards[order];
    if (state.knowledge[order].clued || !isPlayable(state, card))
        return false;
    // A trash clue's tell already asked for it.
    for (let i = 0; i < state.history.length; i++) {
        const u = uniqueTold(state, i);
        if (u && sameId(u, card))
            return true;
    }
    if (gentlemanCards(state).has(order))
        return true;
    const holder = state.hands.findIndex((h) => h.includes(order));
    for (const [o, note] of notes) {
        if (note.unclear || note.giver === holder)
            continue;
        if (!state.hands[note.target].includes(o))
            continue;
        if (note.target === VIEWER) {
            // I can't see my own clued card, but if every reading either waits on this card (so its
            // holder bridges it) or is this very card (so it's a duplicate), there's nothing to clue.
            if (holder === note.target || note.newestAtClue[holder] !== order)
                continue;
            const opts = liveOptions(state, note);
            const bridges = (a) => a.suit === card.suit && a.rank > card.rank && !isSave(state, note.meaning, note.clue, a);
            if (opts.some(bridges) && opts.every((a) => bridges(a) || sameId(a, card)))
                return true;
            continue;
        }
        const waiting = state.cards[o];
        if (waiting.suit !== card.suit || waiting.rank <= card.rank)
            continue;
        if (!note.allowed.some((a) => sameId(a, waiting)))
            continue;
        if (isSave(state, note.meaning, note.clue, waiting))
            continue;
        // The receiver's own newest bridges it when it's visibly the card needed (a self-bridge).
        if (holder === note.target && !note.selfBridge && card.rank !== (state.stacks[card.suit] ?? 0) + 1)
            continue;
        if (note.newestAtClue[holder] === order)
            return true;
    }
    return false;
}
/**
 * Discard management: the player's chop card is still useful, isn't the last copy
 * (that's a save), and no other copy shows in anyone else's hand.
 */
export function exposedChop(state, p) {
    const o = chopOf(state, p);
    if (o === null)
        return false;
    const card = state.cards[o];
    if (isTrash(state, card) || isCritical(state, card))
        return false;
    // Another copy anywhere else, the same hand included, means losing this one is fine.
    return !state.hands.some((h) => h.some((x) => x !== o && sameId(state.cards[x], card)));
}
/** A color clue naming a suit whose cards are all unique (rainbow) can be a save, like a number clue. */
function namesUniqueSuit(state, clue) {
    return clue.kind === 'suit' && state.config.uniqueSuits.includes(clue.suit);
}
/**
 * The opening, before cards start cycling: nobody has discarded yet. The 1s rules
 * (every 1 from a 1 clue is playable, chop-side 1 first) only hold here.
 */
export function isEarlyGame(state) {
    return !state.history.some((h) => h.type === 'discard');
}
// ---------------------------------------------------------------- reading clues
/**
 * How the receiver reads a clue. `before` is the state when the clue was given
 * and `after` the state right after it. `hidden` lists extra players whose
 * hands the reader cannot see (the receiver's own hand is always hidden).
 */
export function readClue(before, after, target, clue, hidden = []) {
    // The first hidden player (other than the receiver) is whose point of view this is.
    const prev = VIEWER;
    const v = hidden.find((h) => h !== target);
    if (v !== undefined)
        VIEWER = v;
    try {
        return readClueFrom(before, after, target, clue, hidden);
    }
    finally {
        VIEWER = prev;
    }
}
function readClueFrom(before, after, target, clue, hidden) {
    const giver = before.currentPlayer;
    const last = after.history.at(-1);
    if (!last || last.type !== 'clue')
        throw new Error('after must be the state right after a clue');
    const touched = last.touched;
    // Hand order, newest first.
    const newlyTouched = after.hands[target].filter((o) => touched.includes(o) && !before.knowledge[o].clued);
    const viewHidden = [target, ...hidden];
    // Rule 3, steps 1-3: playable now, waits on the receiver's (or the giver's visible) clued
    // cards, or waits on cards other players can bridge.
    let stepFocus = -1; // set once the focus is known: same-clue cards may bridge it
    const stepOf = (id) => isPlayable(after, id) ? 'direct'
        : isOwnBridgeable(after, id, target, false, newlyTouched) || isOwnBridgeable(after, id, giver, true) ? 'own-clued'
            : isBridgeable(after, id, [giver, target]) || isChainBridgeable(after, id, giver, target, newlyTouched, clue.kind === 'suit' && stepFocus >= 0, stepFocus) || ((clue.kind === 'suit' || !OFF.has('rlay')) && isLayeredBridgeable(after, id, [giver, target], clue.kind === 'rank')) ? 'bridge'
                : null;
    const reachable = (id) => stepOf(id) !== null;
    if (newlyTouched.length === 0) {
        return {
            touched,
            newlyTouched,
            focus: null,
            meaning: 'play',
            allowed: [],
            unclear: false,
            focusMargin: 1,
            bluffSeat: null,
            bluffOnly: [],
            selfBridge: false,
            explanations: [],
        };
    }
    const chop = chopOf(before, target);
    let focus;
    let focusMargin = 1;
    // A number clue touching the chop focuses it only if the chop card could be a save.
    // Otherwise the focus is the card most likely to be playable, counting that older cards
    // teammates passed over are less likely (usually the newest; ties: newest).
    const chopSave = (clue.kind === 'rank' || namesUniqueSuit(after, clue)) && chop !== null && newlyTouched.includes(chop) &&
        knowledgeCandidates(after, chop, viewHidden).some((c) => isSave(after, 'play-or-save', clue, c.id));
    // A card that was already clued and that this clue pins down exactly, as a card that can
    // be played or bridged, is the most likely playable card: it's the focus (a fill-in that
    // asks for a play, e.g. a known 2 shown to be the red 2, with the red 1 to bridge).
    const pinned = touched.filter((o) => after.hands[target].includes(o) && before.knowledge[o].clued && (() => {
        const all = [...Array(after.config.numPlayers).keys()];
        const now = knowledgeCandidates(after, o, all);
        // Only a color clue naming a known rank one away from playable: a finesse through it.
        return clue.kind === 'suit' && now.length === 1 && knowledgeCandidates(before, o, all).length > 1 &&
            now[0].id.rank === (after.stacks[now[0].id.suit] ?? 0) + 2 && stepOf(now[0].id) !== null;
    })());
    if (chopSave) {
        focus = chop;
    }
    else {
        const odds = newlyTouched.map((o) => {
            const cands = knowledgeCandidates(after, o, viewHidden);
            const total = cands.reduce((n, c) => n + c.weight, 0);
            const good = cands.filter((c) => reachable(c.id)).reduce((n, c) => n + c.weight, 0);
            // A card that has sat in the hand while teammates chose not to clue it is less likely to
            // be playable: halve its odds for each full round it has been passed over.
            const rounds = Math.floor(turnsHeld(before, o) / before.config.numPlayers);
            return total > 0 ? (good / total) * 0.5 ** rounds : 0;
        });
        let bestIndex = 0;
        odds.forEach((p, i) => {
            if (p > odds[bestIndex] + 1e-9)
                bestIndex = i;
        });
        focus = newlyTouched[bestIndex];
        const others = odds.filter((_, i) => i !== bestIndex);
        if (others.length > 0)
            focusMargin = odds[bestIndex] - Math.max(...others);
        // The pinned card is certain to be playable or bridgeable: it wins unless a new card is
        // known playable from the clues alone (the same for every viewer).
        const everyone = [...Array(after.config.numPlayers).keys()];
        const newSure = newlyTouched.some((o) => {
            const c = knowledgeCandidates(after, o, everyone);
            return c.length > 0 && c.every((x) => isPlayable(after, x.id));
        });
        if (pinned.length > 0 && !newSure) {
            focus = pinned[0];
            focusMargin = 1;
        }
    }
    stepFocus = focus;
    const meaning = focus === chop ? 'play-or-save' : 'play';
    const cands = knowledgeCandidates(after, focus, viewHidden).map((c) => c.id);
    const saveable = (id) => isSave(after, meaning, clue, id);
    // Rule 4: the player right after the giver (not the receiver) may be bluffed: they blind-play
    // a playable newest card. A seat whose newest card is already promised to a bridge can't be.
    const seat = (giver + 1) % after.config.numPlayers;
    const seatNewest = seat === target ? null : newestUnclued(before, seat);
    const seatCard = seatNewest !== null && COMMITTED.has(seatNewest) ? null : seatNewest;
    // If the seat is the viewer, they can't see that card: a bluff is possible if it could be playable.
    const seatPlayable = seatCard !== null && (seat === VIEWER
        ? knowledgeCandidates(before, seatCard, [seat]).some((c) => isPlayable(before, c.id))
        : isPlayable(before, before.cards[seatCard]));
    const bluffSeat = seatPlayable ? seat : null;
    const oneAway = (id) => id.rank === (after.stacks[id.suit] ?? 0) + 2;
    // The search: every candidate gets the first explanation that fits, in order.
    const explanations = [];
    for (const id of cands) {
        const step = stepOf(id);
        const kind = step === 'direct' ? 'direct'
            : saveable(id) ? 'save'
                : step !== null ? step
                    : bluffSeat !== null && oneAway(id) ? 'bluff'
                        : bluffSeat !== null && isTrash(after, id) ? 'trash-bluff'
                            : null;
        if (kind)
            explanations.push({ id, kind, rule: RULE_OF[kind] });
    }
    const base = { touched, newlyTouched, focus, meaning, focusMargin, bluffSeat };
    // A color clue on the chop, given while the receiver had no known play (so they'd discard
    // next), is a save when it can be one: a playable card there could wait (g2 move 42).
    if (meaning === 'play-or-save' && clue.kind === 'suit' &&
        explanations.some((e) => e.kind === 'save') && explanations.some((e) => e.kind === 'direct') &&
        target === (giver + 1) % after.config.numPlayers && !hasSureKnownPlay(before, target)) {
        for (let i = explanations.length - 1; i >= 0; i--)
            if (explanations[i].kind === 'direct')
                explanations.splice(i, 1);
    }
    if (explanations.length > 0) {
        const bluffOnly = explanations.filter((e) => e.kind === 'bluff' || e.kind === 'trash-bluff').map((e) => e.id);
        return { ...base, allowed: explanations.map((e) => e.id), unclear: false, bluffOnly, selfBridge: false, explanations };
    }
    // Ladder (experimental) comes before a self-bridge: it reads the same cards as a longer chain.
    if (LADDER) {
        const live = cands.filter((id) => !isTrash(after, id));
        const n = after.config.numPlayers;
        const seats = [];
        for (let s = (giver + 1) % n; seats.length < n; s = (s + 1) % n) {
            seats.push(s);
            if (s === target)
                break;
        }
        // Only a clue on new cards: re-touching a clued card reads as a fill-in instead.
        const fresh = touched.every((o) => newlyTouched.includes(o) || !after.hands[target].includes(o));
        if (fresh && live.length > 0 && seats.length >= 2 && live.every((id) => id.rank >= (after.stacks[id.suit] ?? 0) + 2)) {
            // The clued card itself stays unknown: the ladder doesn't say which suit it is.
            return { ...base, allowed: live, unclear: true, bluffOnly: [], selfBridge: false,
                explanations: live.map((id) => ({ id, kind: 'ladder', rule: RULE_OF.ladder })), ladder: seats };
        }
    }
    // A long chain that others start and the receiver's own newest card finishes. Not when the
    // receiver's newest can simply be the next card: the clued card's suit matches that bridge, and
    // someone's separately clued play isn't part of it (g1 move 7: 3 to P0 is the green 3 after its
    // green 2, not the yellow 3 after P3's clued yellow 1).
    const plain = OFF.has('tailafter') || bridgeSlot(after, target) === null ? [] : cands.filter((id) => !isTrash(after, id) && isSelfBridgeable(after, id, [giver, target]) && id.rank === (after.stacks[id.suit] ?? 0) + 2);
    const tail = plain.length > 0 ? [] : cands.filter((id) => !isTrash(after, id) && isTailSelfBridgeable(after, id, giver, target));
    if (tail.length > 0) {
        const ex = tail.map((id) => ({ id, kind: 'self-bridge', rule: RULE_OF['self-bridge'] }));
        return { ...base, allowed: tail, unclear: false, bluffOnly: [], selfBridge: true, explanations: ex, tailSelf: true };
    }
    // Last step: nobody else can start it, so the receiver's own newest card does.
    const self = bridgeSlot(after, target) === null ? [] : cands.filter((id) => isSelfBridgeable(after, id, [giver, target]));
    if (self.length > 0) {
        const ex = self.map((id) => ({ id, kind: 'self-bridge', rule: RULE_OF['self-bridge'] }));
        return { ...base, allowed: self, unclear: false, bluffOnly: [], selfBridge: true, explanations: ex };
    }
    return { ...base, allowed: cands, unclear: true, bluffOnly: [], selfBridge: false, explanations: [] };
}
/** Does player p know, from clue knowledge alone, that some card of theirs is playable? */
function hasSureKnownPlay(state, p) {
    return state.hands[p].some((o) => {
        const k = knowledgeCandidates(state, o, [p]);
        return k.length > 0 && k.every((c) => isPlayable(state, c.id));
    });
}
function historyToAction(h) {
    if (h.type === 'clue')
        return { type: 'clue', target: h.target, clue: h.clue };
    return { type: h.type, cardOrder: h.card.order };
}
/** Replays the game and records the convention meaning of every clue, keyed by focus card order. */
export function analyzeGame(state, viewer = state.currentPlayer) {
    VIEWER = viewer;
    const first = state.history[0];
    let g = createGame({
        numPlayers: state.config.numPlayers,
        deckOrder: state.cards.map((c) => ({ suit: c.suit, rank: c.rank })),
        startingPlayer: first ? first.player : state.currentPlayer,
        config: state.config,
    });
    const notes = new Map();
    COMMITTED = new Set();
    state.history.forEach((h, historyIndex) => {
        const next = applyAction(g, historyToAction(h));
        if (h.type === 'clue') {
            COMMITTED = committedCards(g, notes);
            const r = readClue(g, next, h.target, h.clue, [viewer]);
            if (r.focus !== null) {
                const prev = notes.get(r.focus);
                let allowed = r.allowed;
                if (prev) {
                    const both = allowed.filter((a) => prev.allowed.some((b) => sameId(a, b)));
                    if (both.length > 0)
                        allowed = both;
                }
                notes.set(r.focus, {
                    giver: h.player,
                    target: h.target,
                    clue: h.clue,
                    historyIndex,
                    meaning: r.meaning,
                    allowed,
                    unclear: r.unclear,
                    newestAtClue: next.hands.map((_, p) => bridgeSlot(next, p)),
                    stacksAtClue: { ...g.stacks },
                    bluffSeat: r.bluffSeat,
                    bluffOnly: r.bluffOnly,
                    selfBridge: r.selfBridge,
                    ...(r.tailSelf ? { tailSelf: true } : {}),
                    ownClued: g.hands[h.target].filter((o) => g.knowledge[o].clued),
                    ...(r.ladder ? { ladder: r.ladder } : {}),
                });
                // In the opening, a 1 clue promises every 1 it newly touches is playable, not just the focus.
                if (h.clue.kind === 'rank' && h.clue.rank === 1 && isEarlyGame(g)) {
                    for (const o of r.newlyTouched) {
                        if (o === r.focus)
                            continue;
                        const ones = knowledgeCandidates(next, o, [h.target]).map((c) => c.id).filter((id) => isPlayable(next, id));
                        if (ones.length === 0)
                            continue;
                        notes.set(o, { ...notes.get(r.focus), meaning: 'play', allowed: ones, unclear: false });
                    }
                }
                else if (h.clue.kind === 'rank' && h.clue.rank === 1) {
                    // After the opening only the focus is promised. Another 1 touched with it is read as
                    // the same card: once the focus plays, the extra copy is trash.
                    for (const o of r.newlyTouched) {
                        if (o === r.focus)
                            continue;
                        const base = knowledgeCandidates(next, o, [h.target]).map((c) => c.id);
                        notes.set(o, { ...notes.get(r.focus), meaning: 'play', allowed: base, unclear: true, sameAs: r.focus });
                    }
                }
            }
            else if (!OFF.has('tempo')) {
                // A repeat clue: it touches only cards already clued and teaches nothing new. Its only
                // message is "play this": a saved card it lands on becomes a play, and if that card isn't
                // playable yet, a bridge request (g3 move 54: P3 repeats P1's rainbow save on P4's rainbow 4).
                const same = h.touched.every((o) => knowledgeCandidates(g, o, [h.target]).length === knowledgeCandidates(next, o, [h.target]).length);
                const saved = h.touched.filter((o) => { const n = notes.get(o); return n !== undefined && n.meaning !== 'play'; });
                if (same && saved.length === 1) {
                    const o = saved[0], prev = notes.get(o);
                    notes.set(o, { ...prev, giver: h.player, clue: h.clue, historyIndex, meaning: 'play', unclear: false,
                        newestAtClue: next.hands.map((_, p) => bridgeSlot(next, p)), stacksAtClue: { ...g.stacks }, tempo: true });
                }
            }
        }
        // A self-bridge blind play shows which chain the clue meant: the card that played connects to
        // the clued card (g1 move 9: P0's newest was the green 2, not the yellow 2, so the 3 is green).
        if (!OFF.has('selfshow') && h.type === 'play' && h.success) {
            const shown = { suit: h.card.suit, rank: (h.card.rank + 1) };
            for (const [o, note] of notes) {
                if (note.target !== h.player || note.unclear || note.sameAs !== undefined || note.historyIndex >= historyIndex)
                    continue;
                if (note.newestAtClue[h.player] !== h.card.order || !next.hands[h.player].includes(o) || h.card.rank >= 5)
                    continue;
                if (note.allowed.some((a) => sameId(a, shown)) || note.allowed.some((a) => a.suit === h.card.suit))
                    continue;
                // Only a reading that needed my own newest: it must now be the suit that played.
                if (!note.allowed.every((a) => a.rank === shown.rank && a.rank > (g.stacks[a.suit] ?? 0) + 1))
                    continue;
                if (!knowledgeCandidates(next, o, [h.player]).some((c) => sameId(c.id, shown)))
                    continue;
                notes.set(o, { ...note, allowed: [shown], selfBridge: false });
            }
        }
        g = next;
    });
    COMMITTED = committedCards(state, notes);
    return notes;
}
/** A save clue on a card that is not playable is a save, not a play that needs bridging. */
function isSave(state, meaning, clue, id) {
    return (meaning === 'play-or-save' &&
        isCritical(state, id) &&
        !colorWouldSave(state, clue, id) &&
        (clue.kind === 'rank' || namesUniqueSuit(state, clue) || isRainbow(state.config, id.suit)));
}
/**
 * A number clue (other than 5) doesn't save a card of a unique suit that has its
 * own clue: the giver would have clued that color instead. So a 4 on the chop is
 * never a rainbow 4 save; it's a play clue (or a save of a last-copy normal 4).
 */
function colorWouldSave(state, clue, id) {
    return (clue.kind === 'rank' && clue.rank < 5 &&
        state.config.uniqueSuits.includes(id.suit) &&
        clueableSuits(state.config).includes(id.suit));
}
/**
 * Does the current player hold a missing card for someone else's play clue?
 * They can see every hand but their own, so if the next card of that suit is
 * not visible in a place where someone else would play it, it must be theirs.
 */
export function bridgeDuty(state, notes) {
    const me = state.currentPlayer;
    /** Still holding this card, unclued? */
    const holds = (p, o) => o != null && state.hands[p].includes(o) && !state.knowledge[o].clued;
    // A trash clue tells: a clue whose only useful reading is one unique card (say the rainbow 1),
    // landing on trash, only lets its receiver see it's trash if they can see that unique card.
    // If I can't see it in any other hand, it's mine: my newest card when the clue was given.
    {
        const dealt = state.config.handSize * state.config.numPlayers;
        for (let i = state.history.length - 1; i >= 0; i--) {
            const h = state.history[i];
            if (h.type !== 'clue' || h.player === me || h.target === me)
                continue;
            const u = uniqueTold(state, i);
            if (u === null || !isPlayable(state, u))
                continue;
            // Once I've blind-played for it, it's answered (a strike means the tell was wrong).
            if (state.history.slice(i + 1).some((e) => e.player === me && e.type === 'play' && !state.knowledge[e.card.order].clued))
                continue;
            if (state.hands.some((hand, q) => q !== me && hand.some((x) => sameId(state.cards[x], u))))
                continue;
            // My newest card at that time: cards drawn by then have lower orders.
            const drawnBy = dealt + state.history.slice(0, i).filter((e) => e.type !== 'clue' && e.drew !== null).length;
            const then = state.hands[me].filter((o) => o < drawnBy && !state.knowledge[o].clued);
            if (then.length === 0)
                continue;
            const newest = Math.max(...then);
            return { needed: u, cardOrder: newest, waitingCard: h.touched[0], waitingHolder: h.target, maybeBluff: false, uniqueTell: true };
        }
    }
    // A gentleman's discard: a teammate threw away a card they knew was playable. If I can't see
    // another copy anywhere (and none of my clued cards could be it), mine is my newest card then.
    {
        const dealt = state.config.handSize * state.config.numPlayers;
        for (let i = state.history.length - 1; i >= 0; i--) {
            const h = state.history[i];
            if (h.type !== 'discard' || h.player === me)
                continue;
            const u = gentlemanTold(state, i);
            if (u === null || !isPlayable(state, u))
                continue;
            if (state.history.slice(i + 1).some((e) => e.player === me && e.type === 'play' && !state.knowledge[e.card.order].clued))
                continue;
            if (state.hands.some((hand, q) => q !== me && hand.some((x) => sameId(state.cards[x], u))))
                continue;
            if (state.hands[me].some((x) => state.knowledge[x].clued && state.knowledge[x].possibleSuits.includes(u.suit) &&
                state.knowledge[x].possibleRanks.includes(u.rank)))
                continue;
            const drawnBy = dealt + state.history.slice(0, i).filter((e) => e.type !== 'clue' && e.drew !== null).length;
            const then = state.hands[me].filter((o) => o < drawnBy && !state.knowledge[o].clued);
            if (then.length === 0)
                continue;
            return { needed: u, cardOrder: Math.max(...then), waitingCard: h.card.order, waitingHolder: h.player, maybeBluff: false, gentleman: true };
        }
    }
    // Layered bridge from a number clue (g3 moves 34-43): a number clue on a card that needs two or
    // more cards first, and nobody else shows the missing ones. Its readers can't see layers in
    // their own hand (isLayeredBridgeable), so the one holding them works it out here: I blind-play
    // my newest card at the clue, then the next, until the stack catches up (or one misses).
    if (!OFF.has('rlayer')) {
        const dealt = state.config.handSize * state.config.numPlayers;
        for (const [o, note] of notes) {
            if (note.clue.kind !== 'rank' || note.giver === me || note.target === me)
                continue;
            if (!state.hands[note.target].includes(o))
                continue;
            const c = state.cards[o];
            if (!note.unclear && note.allowed.some((x) => sameId(x, c)))
                continue;
            // A 5 clue saves or stalls; it never asks for layers (g1 table, move 43: the green 5).
            if (note.clue.rank === 5)
                continue;
            // Nor does a clue that re-touches a card clued earlier: it was for that card, and this one
            // is kept for later (5p rainbow seed 240: 4 pins P0's clued red 4 and touches a green 4).
            const ch = state.history[note.historyIndex];
            if (ch?.type === 'clue' && ch.touched.some((x) => x !== o && [...notes.values()].some((m) => m.historyIndex < note.historyIndex && state.history[m.historyIndex]?.type === 'clue' && state.history[m.historyIndex].touched.includes(x))))
                continue;
            // A saved card waits on nobody (g1 table, move 43: a 5 save is not a layered bridge).
            if (isSave(state, note.meaning, note.clue, c) || bridgeFailed(state, note))
                continue;
            const top = state.stacks[c.suit] ?? 0;
            const mineSince = state.history.slice(note.historyIndex + 1).filter((h) => h.player === me);
            if (!mineSince.every((h) => h.type === 'play' && h.success && h.card.suit === c.suit && !state.knowledge[h.card.order].clued))
                continue;
            if (c.rank - top - 1 < 1 || c.rank - (note.stacksAtClue[c.suit] ?? 0) - 1 < 2)
                continue;
            if (state.hands.some((h, q) => q !== me && h.some((x) => state.cards[x].suit === c.suit && state.cards[x].rank > top && state.cards[x].rank < c.rank)))
                continue;
            // My newest unclued card among those I held when the clue was given.
            const drawnBy = dealt + state.history.slice(0, note.historyIndex).filter((e) => e.type !== 'clue' && e.drew !== null).length;
            const then = state.hands[me].filter((x) => x < drawnBy && !state.knowledge[x].clued);
            if (then.length === 0)
                continue;
            // If a clue since has shown me the next layer in my hand, I play that one, not a blind card
            // (g3 move 34: after the red 2, a 3 clue marks the red 3; the blue 2 isn't a layer).
            const needed = { suit: c.suit, rank: (top + 1) };
            if (!OFF.has('layerclued') && state.hands[me].some((x) => x < drawnBy && state.knowledge[x].clued &&
                state.history.slice(note.historyIndex + 1).some((e) => e.type === 'clue' && e.touched.includes(x)) &&
                cardCandidates(state, x, me, notes, [me]).some((k) => sameId(k.id, needed))))
                continue;
            return { needed, cardOrder: Math.max(...then), waitingCard: o, waitingHolder: note.target, maybeBluff: false, layer: true };
        }
    }
    // Ladder (experimental): my turn to blind-play, if everyone before me in it did, successfully.
    if (LADDER) {
        for (const [o, note] of notes) {
            if (!note.ladder || note.giver === me || !note.ladder.includes(me))
                continue;
            if (!state.hands.some((h) => h.includes(o)))
                continue;
            const since = state.history.slice(note.historyIndex + 1);
            if (since.some((h) => h.player === me))
                continue;
            const before = note.ladder.slice(0, note.ladder.indexOf(me));
            const ok = before.every((s) => {
                const e = since.find((h) => h.player === s);
                return e !== undefined && e.type === 'play' && e.success;
            });
            if (!ok)
                continue;
            const x = me === note.target ? newestUnclued(state, me) : note.newestAtClue[me];
            if (!holds(me, x))
                continue;
            return { needed: { suit: state.config.suits[0], rank: 1 }, cardOrder: x, waitingCard: o, waitingHolder: note.target, maybeBluff: false, ladder: true };
        }
    }
    for (let p = 0; p < state.config.numPlayers; p++) {
        if (p === me)
            continue;
        for (const o of state.hands[p]) {
            const note = notes.get(o);
            if (!note || note.giver === me || note.unclear || bridgeFailed(state, note))
                continue;
            const card = state.cards[o];
            // Trash bluff: a play clue landing on a card I can see is trash only makes sense as a
            // bluff on me, the player right after the giver. Blind-play my newest card.
            if (isTrash(state, card) && note.bluffSeat === me && bluffOutcome(state, note) === 'pending' &&
                note.allowed.some((a) => sameId(a, card)) && holds(me, note.newestAtClue[me])) {
                return { needed: card, cardOrder: note.newestAtClue[me], waitingCard: o, waitingHolder: p, maybeBluff: true, trashBluff: true };
            }
            if (isPlayable(state, card) || isTrash(state, card))
                continue;
            if (!note.allowed.some((a) => sameId(a, card)))
                continue;
            if (isSave(state, note.meaning, note.clue, card))
                continue;
            // After a bluff the clued card is known to be one away: nobody bridges it.
            if (bluffOutcome(state, note, card) === 'bluff')
                continue;
            const mine = note.newestAtClue[me];
            const needed = { suit: card.suit, rank: ((state.stacks[card.suit] ?? 0) + 1) };
            if (!holds(me, mine))
                continue; // that card has been played or discarded since
            // The receiver of a self-bridge clue supplies the first missing card themselves.
            if (note.selfBridge && holds(p, note.newestAtClue[p]) && needed.rank === (note.stacksAtClue[card.suit] ?? 0) + 1)
                continue;
            // A layered bridge: q already blind-played their newest card for this clue, so their next
            // layer is the newest card they held then (g3: P1's blue 1, then blue 2).
            const nextLayer = (q, x) => {
                const top = note.newestAtClue[q];
                if (top === null || top === undefined || holds(q, top) || state.knowledge[x].clued)
                    return false;
                const older = state.hands[q].filter((y) => y < top && !state.knowledge[y].clued);
                return older.length > 0 && Math.max(...older) === x;
            };
            const someoneElse = state.hands.some((hand, q) => q !== me &&
                q !== note.giver &&
                hand.some((x) => sameId(state.cards[x], needed) &&
                    // The receiver can bridge it only with a card that was already clued.
                    (q === p
                        // The receiver's own clued card, or their newest: a self-bridge I can see.
                        ? note.ownClued.includes(x) || (x === note.newestAtClue[p] && holds(p, x)) ||
                            // or another card the same color clue touched (g3: P4's green 2 under its green 3)
                            (x !== o && note.clue.kind === 'suit' && state.history[note.historyIndex].touched?.includes(x) === true)
                        : state.knowledge[x].clued || (x === note.newestAtClue[q] && holds(q, x)) || nextLayer(q, x))));
            if (someoneElse)
                continue;
            // The same clue touched the missing card in their own hand, and it's been lost since: the
            // clue never asked anyone to blind-play (4p rainbow seed 237: P3's yellow clue marked the
            // yellow 3 and 4; after P3 threw the 3, P2 blind-played for it and struck).
            const ch = state.history[note.historyIndex];
            if (!OFF.has('ownlost') && ch?.type === 'clue' && ch.touched.some((x) => x !== o && sameId(state.cards[x], needed) && !state.hands[p].includes(x)))
                continue;
            // A repeat clue's giver couldn't see their own hand: if they hold the missing card, it's
            // theirs, and the rest of us clue it rather than blind-play (g3 moves 57-58: P3 holds the
            // rainbow 3, P1 discards and P2 clues rainbow to P3).
            if (note.tempo && note.giver !== me && state.hands[note.giver].some((x) => sameId(state.cards[x], needed)))
                continue;
            // My clued card that can be the missing card, with nobody else visibly holding it clued:
            // the clue on their card says mine is it (the giver could see both). Play it.
            if (note.giver !== me) {
                const cluedMine = state.hands[me].filter((x) => state.knowledge[x].clued && !notes.has(x) &&
                    state.history.findIndex((h) => h.type === 'clue' && h.touched.includes(x)) < note.historyIndex &&
                    cardCandidates(state, x, me, notes).some((cand) => sameId(cand.id, needed)));
                const elseClued = state.hands.some((h, q) => q !== me && h.some((x) => state.knowledge[x].clued && sameId(state.cards[x], needed)));
                // Not if one of my focused clued cards could be it (that reading comes first), and only
                // if the card is known to be that suit and the missing card is its likeliest identity.
                const notedToo = state.hands[me].some((x) => notes.has(x) && x !== o &&
                    cardCandidates(state, x, me, notes).some((cand) => sameId(cand.id, needed)));
                const sure = cluedMine.length === 1 && (() => {
                    const live = cardCandidates(state, cluedMine[0], me, notes).filter((c) => !isTrash(state, c.id));
                    const top = Math.max(...live.map((c) => c.weight));
                    return live.length > 0 && live.every((c) => c.id.suit === needed.suit) &&
                        live.some((c) => sameId(c.id, needed) && c.weight === top);
                })();
                if (sure && !notedToo && !elseClued) {
                    return { needed, cardOrder: cluedMine[0], waitingCard: o, waitingHolder: p, maybeBluff: false, viaClued: true };
                }
            }
            // If one of my clued cards could be the missing card, the bridge goes
            // through that card, not a blind play from my newest slot.
            const viaClued = state.hands[me].some((x) => state.knowledge[x].clued &&
                cardCandidates(state, x, me, notes).some((cand) => sameId(cand.id, needed)));
            if (!viaClued) {
                // Mid-layer: I already blind-played my newest card for an earlier clue of this suit, so
                // my next layer is the newest card I held then (g3 move 22: the blue 2 in slot 2, not
                // the purple 3 drawn since).
                for (const [f2, n2] of notes) {
                    // The earlier clue's card is still waiting, above the card needed now.
                    if (n2 === note || state.cards[f2]?.suit !== card.suit || state.cards[f2].rank <= needed.rank || !state.hands.some((h, q) => q !== me && h.includes(f2)))
                        continue;
                    const top2 = n2.newestAtClue[me];
                    if (top2 === null || top2 === undefined || holds(me, top2))
                        continue;
                    if (state.knowledge[top2].clued || !state.history.some((h) => h.type === 'play' && h.success && h.player === me && h.card.order === top2))
                        continue;
                    // ...and the earlier clue needs more of this suit than that one card (a real layer).
                    if (!n2.allowed.some((a) => a.suit === card.suit && a.rank >= (n2.stacksAtClue[card.suit] ?? 0) + 3))
                        continue;
                    const older = state.hands[me].filter((y) => y < top2 && !state.knowledge[y].clued);
                    if (older.length > 0) {
                        return { needed, cardOrder: Math.max(...older), waitingCard: o, waitingHolder: p, maybeBluff: false };
                    }
                }
                return { needed, cardOrder: mine, waitingCard: o, waitingHolder: p, maybeBluff: note.bluffSeat === me };
            }
        }
    }
    // A self-bridge in my own hand comes after bridges others can see: those are certain,
    // while my self-bridge is a last-resort reading of my own clue.
    for (const o of state.hands[me]) {
        const note = notes.get(o);
        if (!note || !note.selfBridge || note.target !== me || note.unclear || bridgeFailed(state, note))
            continue;
        const mine = note.newestAtClue[me];
        if (!holds(me, mine))
            continue; // already played it
        const first = note.allowed[0];
        if (note.tailSelf) {
            // My newest is the last link: play it once the others have brought the stack up to it.
            if (note.allowed.length !== 1)
                continue;
            const tailId = { suit: first.suit, rank: (first.rank - 1) };
            if (!isPlayable(state, tailId))
                continue;
            return { needed: tailId, cardOrder: mine, waitingCard: o, waitingHolder: me, maybeBluff: false, self: true };
        }
        const needed = { suit: first.suit, rank: ((note.stacksAtClue[first.suit] ?? 0) + 1) };
        return { needed, cardOrder: mine, waitingCard: o, waitingHolder: me, maybeBluff: false, self: true };
    }
    return null;
}
// ---------------------------------------------------------------- scoring moves
/**
 * Scores every legal move for the current player, best first. Scores are
 * relative: they rank moves within one position, nothing more.
 */
/** Played forward without a fix: does teammate t never play any of its misread cards before they
 *  become playable? Their next turn goes elsewhere, and by the turn after, every one is safe. */
function safeWithoutFix(state, first, t, wrong) {
    LOOKAHEAD_DEPTH++;
    const prevV = VIEWER, prevC = COMMITTED;
    try {
        let sim = applyAction(state, first.action);
        let seen = 0;
        for (let k = 0; k < 2 * state.config.numPlayers + 1 && sim.status === 'ongoing'; k++) {
            const p = sim.currentPlayer;
            // Nobody gives the fix along the way: the question is whether it's ever needed.
            const recs = recommend(sim);
            const others = recs.filter((m) => !(m.action.type === 'clue' && m.action.target === t));
            // On a near tie, a sure play: it's the progress that makes their card safe (g2 move 51: the green 4).
            const top = p === t ? recs[0] : others.find((m) => m.action.type === 'play' && m.kind === 'play' && others[0].score - m.score <= 1) ?? others[0];
            if (!top)
                return false;
            const misplays = p === t && top.action.type === 'play' && wrong.includes(top.action.cardOrder) && !isPlayable(sim, sim.cards[top.action.cardOrder]);
            if (misplays)
                return false;
            // Their turn after next: safe only if the card has become playable by then (or was played).
            if (p === t && seen++ === 1)
                return wrong.every((o) => !sim.hands[t].includes(o) || isPlayable(sim, sim.cards[o]));
            const strikes = sim.strikes;
            sim = applyAction(sim, top.action);
            if (sim.strikes > strikes)
                return false;
        }
        return false;
    }
    finally {
        LOOKAHEAD_DEPTH--;
        VIEWER = prevV;
        COMMITTED = prevC;
    }
}
let IN_TWOSAVE = false;
export function recommend(state) {
    if (LOOKAHEAD_DEPTH === 0)
        CHAIN_FOCUS.clear();
    const me = state.currentPlayer;
    const notes = analyzeGame(state);
    const duty = bridgeDuty(state, notes);
    const myChop = chopOf(state, me);
    // Was my current chop protected by a trash clue (all touched cards trash, given while this
    // card was already my chop, and I then discarded the trash)?
    const chopProtected = myChop !== null && (chopIsProtected(state, me) || screamedChop(state, me));
    const nextChop = chopProtected
        ? [...state.hands[me]].reverse().find((o) => o !== myChop && !state.knowledge[o].clued) ?? null
        : null;
    const n = state.config.numPlayers;
    const lastStrike = state.strikes === state.config.maxStrikes - 1;
    const mine = new Map(state.hands[me].map((o, slot) => {
        const cands = cardCandidates(state, o, me, notes);
        const total = cands.reduce((s, c) => s + c.weight, 0);
        const playableWeight = cands.filter((c) => isPlayable(state, c.id)).reduce((s, c) => s + c.weight, 0);
        return [
            o,
            {
                slot,
                cands,
                allPlayable: cands.length > 0 && playableWeight === total,
                // A clued card whose reading collapsed to trash is still kept if what I know of it
                // could be a last copy: the reading may have been out of date (4p rainbow seed 118).
                allTrash: cands.length > 0 && cands.every((c) => isTrash(state, c.id)) &&
                    // A clued card that might still be a last copy isn't thrown on the conventions' word alone,
                    // except a clued 1: by now a live 1 would have been played (g1 move 29, g2 moves 28 and 40:
                    // every other 1 is played, and the table knows it isn't the rainbow 1).
                    !(!OFF.has('1') && state.knowledge[o].clued && !(state.knowledge[o].possibleRanks.length === 1 && state.knowledge[o].possibleRanks[0] === 1 && !OFF.has('dead1')) &&
                        knowledgeCandidates(state, o, [me]).some((c) => !isTrash(state, c.id) && isCritical(state, c.id))) &&
                    // "They could have saved it and didn't" only says the chop isn't a last copy, not that it's
                    // dead: it stays a chop discard, not known trash (g4 turn 38: P2's chop could be the rainbow 1).
                    !(!OFF.has('chopguess') && o === myChop && !state.knowledge[o].clued && notSavedByPrevious(state, me, o) &&
                        knowledgeCandidates(state, o, [me]).some((c) => !isTrash(state, c.id))),
                pPlay: total > 0 ? playableWeight / total : 0,
            },
        ];
    }));
    const describe = (cands) => cands.map((c) => cardName(c.id)).join(', ');
    const myKnownPlay = [...mine.values()].some((m) => m.allPlayable);
    const early = isEarlyGame(state);
    /** Does a teammate already know they have a play? Then they won't discard next turn. */
    // A reading that only works if my newest card bridges it dies when I don't blind-play this
    // turn: the holder sees that and knows the card is the direct play.
    const onlyMyBridge = (id, p) => {
        if (id.rank !== (state.stacks[id.suit] ?? 0) + 2)
            return false;
        const need = { suit: id.suit, rank: (id.rank - 1) };
        const mine = newestUnclued(state, me);
        // Only when my newest could be that card, and the holder can't be the one to bridge it.
        return mine !== null && !COMMITTED.has(mine) && cardIs(state, me, mine, need) && n > 2 &&
            !state.hands.some((h, q) => q !== me && q !== p && h.some((x) => sameId(state.cards[x], need)));
    };
    // What the receiver will actually think of the card after the clue: every option playable?
    const receiverSeesPlay = (after, o, t) => {
        const prev = VIEWER, prevC = COMMITTED;
        try {
            const ns = analyzeGame(after, t);
            const c = cardCandidates(after, o, t, ns, [t, me]);
            return c.length > 0 && c.every((x) => isPlayable(after, x.id));
        }
        finally {
            VIEWER = prev;
            COMMITTED = prevC;
        }
    };
    /** Could the player after p bluff out the newest card of the player after that? */
    const bluffAfter = (p) => {
        const x = (p + 2) % n;
        if (x === me || x === p)
            return false;
        const o = newestUnclued(state, x);
        return o !== null && isPlayable(state, state.cards[o]) && !COMMITTED.has(o) &&
            !state.hands.some((h) => h.some((y) => state.knowledge[y].clued && sameId(state.cards[y], state.cards[o])));
    };
    /**
     * Would they still be busy without a play? With plenty of clues left, a player with no play
     * gives a clue rather than discard, so their chop is safe this round (g3 ladder what-if, move 5).
     */
    const BUSY_TH = +(globalThis.process?.env?.WR_BUSY ?? 99);
    const wontDiscard = (p) => hasKnownPlay(p) || state.clueTokens - 1 >= BUSY_TH;
    // What a convention pins in my own hand, a teammate sees plainly (g4 turn 38: P2's purple 4).
    const myPins = new Map();
    if (!OFF.has('mypins'))
        for (const [o, m] of mine)
            if (state.knowledge[o].clued && m.cands.length === 1)
                myPins.set(o, m.cands[0].id);
    const withPins = (f) => {
        if (myPins.size === 0)
            return f();
        for (const [o, id] of myPins)
            PINNED.set(o, id);
        try {
            return f();
        }
        finally {
            PINNED.clear();
        }
    };
    const hasKnownPlay = (p) => 
    // A blind play they owe (a bridge or a tell) keeps them busy too.
    (p !== me && state.hands[p].some((o) => COMMITTED.has(o))) ||
        withPins(() => state.hands[p].some((o) => {
            const cands = cardCandidates(state, o, p, notes, [p, me]);
            return cands.length > 0 && cands.every((c) => isPlayable(state, c.id)) &&
                // They see another clued copy of it in a teammate's hand: by good touch they'll doubt
                // theirs is that card, so it isn't a play they're sure of (benchmark s5003: P1's yellow 2).
                (OFF.has('dupdoubt') || !cands.some((c) => state.hands.some((h, q) => q !== p && q !== me &&
                    h.some((x) => state.knowledge[x].clued && sameId(state.cards[x], c.id)))));
        }));
    /** Does q already read card o as a play? */
    const hasKnownPlayCard = (q, o) => {
        const c = cardCandidates(state, o, q, notes, [q, me]);
        return c.length > 0 && c.every((x) => isPlayable(state, x.id));
    };
    /** Their card reads as a play once I don't bridge it this turn (for save urgency). */
    const playsUnlessIBridge = (p) => state.hands[p].some((o) => {
        const cands = cardCandidates(state, o, p, notes, [p, me]);
        return cands.some((c) => isPlayable(state, c.id)) &&
            cands.every((c) => isPlayable(state, c.id) || onlyMyBridge(c.id, p)) &&
            // Same doubt as a known play: another clued copy they can see (seed 5003 turn 13: P1's yellow 2).
            (OFF.has('dupdoubt2') || !cands.some((c) => state.hands.some((h, q) => q !== p && q !== me &&
                h.some((x) => x !== o && state.knowledge[x].clued && sameId(state.cards[x], c.id)))));
    });
    /** Is this card already clued somewhere I can see (so cluing it again duplicates)? */
    /** Who already holds this card clued, if anyone I can see. */
    const alreadyClued = (id, except) => state.hands.findIndex((hand, p) => p !== me && hand.some((o) => o !== except && state.knowledge[o].clued && sameId(state.cards[o], id)));
    const scoreAction = (a) => {
        if (a.type === 'play') {
            const info = mine.get(a.cardOrder);
            if (duty && a.cardOrder === duty.cardOrder) {
                const waiting = state.cards[duty.waitingCard];
                if (duty.trashBluff) {
                    return {
                        action: a,
                        kind: 'bridge',
                        score: 95,
                        reason: `${playerName(duty.waitingHolder)} was clued a ${cardName(waiting)}, which is already trash. You're right ` +
                            `after the clue giver, so it's a trash bluff: blind-play your newest card.`,
                    };
                }
                if (duty.ladder) {
                    return {
                        action: a,
                        kind: 'bridge',
                        score: 95,
                        reason: `Ladder: ${playerName(duty.waitingHolder)}'s clued card needs more cards than anyone shows, so each player from the ` +
                            `giver's left through ${playerName(duty.waitingHolder)} blind-plays their newest card in turn. Your turn: ` +
                            (info.slot === 0 ? 'slot 1.' : `your newest card then (now slot ${info.slot + 1}).`),
                    };
                }
                if (duty.layer) {
                    return {
                        action: a,
                        kind: 'bridge',
                        score: 95,
                        reason: `Layered bridge: ${playerName(duty.waitingHolder)} was clued a ${cardName(waiting)} with a number, and nobody else shows the cards it needs. ` +
                            `They're in your hand: blind-play ` + (info.slot === 0 ? 'your newest card (slot 1).' : `your newest card from when the clue was given (now slot ${info.slot + 1}).`),
                    };
                }
                if (duty.viaClued) {
                    return {
                        action: a,
                        kind: 'play',
                        score: 86,
                        reason: `${playerName(duty.waitingHolder)} was clued a ${cardName(state.cards[duty.waitingCard])}, which needs the ${cardName(duty.needed)} first. ` +
                            `Your clued card is the only one that can be it, and the clue giver could see both, so it is: play it.`,
                    };
                }
                if (duty.gentleman) {
                    return {
                        action: a,
                        kind: 'bridge',
                        score: 95,
                        reason: `${playerName(duty.waitingHolder)} discarded the ${cardName(duty.needed)}, which they knew was playable: a gentleman's discard. ` +
                            `Nobody else shows another copy, so it's ` +
                            (info.slot === 0 ? 'your newest card (slot 1): play it.' : `your newest card when they discarded (now slot ${info.slot + 1}): play it.`),
                    };
                }
                if (duty.uniqueTell) {
                    return {
                        action: a,
                        kind: 'bridge',
                        score: 95,
                        reason: `Reverse bluff: ${playerName(duty.waitingHolder)} was clued a card that could only be useful as the ${cardName(duty.needed)}, and it ` +
                            `was trash: they could only know that by seeing the ${cardName(duty.needed)}. Nobody else shows it, so it's ` +
                            (info.slot === 0 ? 'your newest card (slot 1).' : `your newest card when the clue was given (now slot ${info.slot + 1}).`),
                    };
                }
                if (duty.self) {
                    return {
                        action: a,
                        kind: 'bridge',
                        score: 95,
                        reason: duty.needed.rank > (notes.get(duty.waitingCard)?.stacksAtClue[duty.needed.suit] ?? 0) + 1
                            ? `The rest of the chain is in: the last missing card for your clued card is the ${cardName(duty.needed)}, and it's yours. ` +
                                `Blind-play ${info.slot === 0 ? 'your newest card (slot 1)' : `your newest card when the clue was given (now slot ${info.slot + 1})`}.`
                            : `Your clued card can't be playable and nobody else can start its bridge, so the first missing card ` +
                                `must be ${info.slot === 0 ? 'your newest card (slot 1)' : `your newest card when the clue was given that wasn't already promised to another bridge (now slot ${info.slot + 1})`}. ` +
                                `Blind-play it.`,
                    };
                }
                return {
                    action: a,
                    kind: 'bridge',
                    score: 95,
                    reason: `${playerName(duty.waitingHolder)} was clued a ${cardName(waiting)}, which needs the ` +
                        `${cardName(duty.needed)} first. Nobody else shows it, so it must be ` +
                        (info.slot === 0
                            ? 'your newest card (slot 1).'
                            : `your newest card when the clue was given that wasn't already promised to another bridge (now slot ${info.slot + 1}).`) +
                        (duty.maybeBluff ? " You're right after the clue giver, so it may also be a bluff." : ''),
                };
            }
            if (info.allPlayable) {
                // Known 1s: play the one nearest the chop first. It's the one you'd lose next,
                // so it's the more important 1. Other known plays go newest first.
                const isOne = early && info.cands.every((c) => c.id.rank === 1);
                const otherOnes = [...mine.values()].filter((m) => m !== info && m.allPlayable && m.cands.every((c) => c.id.rank === 1)).length;
                // In the final round a clue back is worth nothing, but unlocking a teammate who still has a
                // turn is worth a whole card (game 3 move 59: the rainbow 3 before the yellow 5).
                let unlock = 0;
                if (state.turnsLeft !== null && info.cands.length === 1) {
                    const id = info.cands[0].id;
                    for (let k = 1; k < state.turnsLeft; k++) {
                        const q = (me + k) % n;
                        if (state.hands[q].some((o) => state.knowledge[o].clued && sameId(state.cards[o], { suit: id.suit, rank: (id.rank + 1) })))
                            unlock = 3;
                    }
                }
                const posAt = positionalMarks(state, me, [me]).get(a.cardOrder);
                return {
                    action: a,
                    kind: 'play',
                    score: (isOne ? 84 + info.slot : 80 - info.slot * 0.5) + unlock,
                    reason: isOne && otherOnes
                        ? `Known playable 1 (${describe(info.cands)}). In the opening, with several 1s, play the one nearest your chop first: it's the one you'd lose next.`
                        : posAt !== undefined && !state.knowledge[a.cardOrder].clued
                            ? `Positional discard: ${playerName(state.history[posAt].player)} threw away a card from the slot this one was in, which says it plays. It can only be ${describe(info.cands)}.`
                            : `Known playable: it can only be ${describe(info.cands)}. Newest plays go first.`,
                };
            }
            // Strikes are a resource: with every clue token in the bank you can't discard, so
            // bombing known trash clears it instead of wasting a turn on an empty clue.
            if (info.allTrash && state.clueTokens === state.config.maxClueTokens && !lastStrike) {
                return {
                    action: a,
                    kind: 'bomb',
                    score: 30,
                    reason: 'Known trash, and with all clue tokens in the bank you can’t discard it. Bombing it costs a strike but clears the card.',
                };
            }
            // Endgame: with the deck nearly gone and a strike to spare, an even-odds play is worth more
            // than a discard; there's no time left to clue it (g2: P0's purple 5, P1's red 3).
            if (!lastStrike && state.drawPile.length <= state.config.numPlayers && info.pPlay >= 0.5 && a.cardOrder !== chopOf(state, me)) {
                return {
                    action: a,
                    kind: 'gamble',
                    score: 58 + 10 * info.pPlay - 0.1 * info.slot,
                    reason: `About ${Math.round(info.pPlay * 100)}% to be playable, the deck is almost gone and a strike is still safe: worth the shot.`,
                };
            }
            const note = notes.get(a.cardOrder);
            if (note && !note.unclear && info.pPlay < 1) {
                return {
                    action: a,
                    kind: 'too-early',
                    score: -30,
                    reason: `It was clued, but it could still be ${describe(info.cands)}. Wait until it is surely playable.`,
                };
            }
            if (state.knowledge[a.cardOrder].clued && info.pPlay > 0) {
                return {
                    action: a,
                    kind: 'gamble',
                    score: lastStrike ? -80 : -50 + 30 * info.pPlay,
                    reason: `About ${Math.round(info.pPlay * 100)}% to be playable. Not something the conventions ask for.`,
                };
            }
            return {
                action: a,
                kind: 'blind-play',
                score: lastStrike ? -90 : -40,
                reason: 'Blind play with no clue or bridge asking for it.',
            };
        }
        if (a.type === 'discard') {
            const info = mine.get(a.cardOrder);
            // Endgame: throwing away a card that isn't my natural discard points at a teammate's card in
            // the same slot. Good if exactly the card that plays soon gets read; a strike if not.
            if (!OFF.has('positional') && state.drawPile.length <= positionalDeck(state) && LOOKAHEAD_DEPTH === 0) {
                const after = applyAction(state, a);
                const i = after.history.length - 1;
                if (positionalSlot(after, i) !== null) {
                    const st = stacksAfterClued(after, i, [me]);
                    const reads = [];
                    for (let q = 0; q < n; q++) {
                        if (q === me)
                            continue;
                        // In the final round, someone with no turn left can't act on it, right or wrong.
                        if (after.turnsLeft !== null && (q - me + n) % n > after.turnsLeft)
                            continue;
                        const o = positionalTarget(after, i, q, [q]);
                        if (o !== null && after.hands[q].includes(o))
                            reads.push({ q, o, good: playsSoon(st, after.cards[o], after) });
                    }
                    const bad = reads.find((x) => !x.good);
                    if (bad) {
                        return { action: a, kind: 'bad-discard', score: -40,
                            reason: `Near the end, a discard from slot ${info.slot + 1} that isn't your chop points at ${playerName(bad.q)}'s card in that slot, the ${cardName(after.cards[bad.o])}, which doesn't play: a strike.` };
                    }
                    // Already told, by a clue or an earlier positional discard: nothing new.
                    const good = reads.filter((x) => x.good && !hasKnownPlayCard(x.q, x.o) && !positionalMarks(state, x.q, [x.q]).has(x.o));
                    if (good.length === 1) {
                        const g = good[0];
                        // Throwing away a card that could be a last copy costs what it might be.
                        const w = info.cands.reduce((t, c) => t + c.weight, 0);
                        const pCrit = w > 0 ? info.cands.filter((c) => !isTrash(state, c.id) && isCritical(state, c.id)).reduce((t, c) => t + c.weight, 0) / w : 0;
                        const pUseful = w > 0 ? info.cands.filter((c) => !isTrash(state, c.id)).reduce((t, c) => t + c.weight, 0) / w : 0;
                        // A discard draws a card, so it shortens the endgame: with a clue to give instead, a play
                        // clue that stalls is usually better (3p benchmark).
                        return { action: a, kind: 'positional', score: (state.clueTokens === 0 ? 75 : state.clueTokens <= 2 ? 66 : 58) - Math.round(30 * pUseful + 60 * pCrit),
                            reason: `Positional discard: near the end, throwing away your slot ${info.slot + 1} card instead of your chop points at ${playerName(g.q)}'s card in the same slot, the ${cardName(after.cards[g.o])}, which plays` +
                                (isPlayable(state, after.cards[g.o]) ? '' : ' once the clued cards before it are played') + `. You get a clue back too.` };
                    }
                }
            }
            // Scream discard: with no clue to save the next player's last-copy chop, throw away another
            // card instead of mine to tell them to keep it. A discard that would scream by accident
            // (nothing there to save) misleads them, so the natural discard wins.
            if (!OFF.has('scream') && state.clueTokens === 0 && LOOKAHEAD_DEPTH === 0 && n > 2) {
                const after = applyAction(state, a);
                if (isScream(after, after.history.length - 1)) {
                    const nx = (me + 1) % n;
                    const c = chopOf(state, nx);
                    const needed = c !== null && !chopIsProtected(state, nx) && !screamedChop(state, nx) && isCritical(state, state.cards[c]) && !isTrash(state, state.cards[c]) &&
                        !hasKnownPlay(nx) && !state.hands[nx].some((o) => { const k = cardCandidates(state, o, nx, notes, [nx, me]); return k.length > 0 && k.every((x) => isTrash(state, x.id)); });
                    if (!needed) {
                        return { action: a, kind: 'bad-discard', score: 2,
                            reason: `With no clues, a discard that isn't your chop is a scream discard: ${playerName(nx)} would keep their chop for nothing.` };
                    }
                    const w = info.cands.reduce((t, x) => t + x.weight, 0);
                    const pUseful = w > 0 ? info.cands.filter((x) => !isTrash(state, x.id)).reduce((t, x) => t + x.weight, 0) / w : 0;
                    const pCrit = w > 0 ? info.cands.filter((x) => !isTrash(state, x.id) && isCritical(state, x.id)).reduce((t, x) => t + x.weight, 0) / w : 0;
                    // Discarding my chop already gives them a clue to spend instead of discarding, so a scream
                    // only earns its keep when my chop is worth more than the card I'd throw (benchmarks: an
                    // eager scream loses about half a point in 4-player rainbow).
                    const chopInfo = myChop !== null ? mine.get(myChop) : undefined;
                    const cw = chopInfo ? chopInfo.cands.reduce((t, x) => t + x.weight, 0) : 0;
                    const chopCrit = chopInfo && cw > 0 ? chopInfo.cands.filter((x) => !isTrash(state, x.id) && isCritical(state, x.id)).reduce((t, x) => t + x.weight, 0) / cw : 0;
                    return { action: a, kind: 'scream', score: 60 + Math.round(40 * chopCrit) - Math.round(25 * pUseful + 60 * pCrit),
                        reason: `Scream discard: there's no clue to save the ${cardName(state.cards[c])} on ${playerName(nx)}'s chop, the last copy. ` +
                            `Throwing away your slot ${info.slot + 1} card instead of your chop tells them to keep it, and gives them a clue back.` };
                }
            }
            if (info.allTrash) {
                // Above a chop discard at the same value: known trash always goes first.
                // Low on clues a chop discard scores up to 65, so trash has to beat that too (benchmark s5002:
                // P2 threw a blue 5 off the chop while holding three known trash cards).
                const trashScore = OFF.has('trashfirst') ? 55 : Math.max(55, 26 + 5 * (state.config.maxClueTokens - state.clueTokens));
                return { action: a, kind: 'discard-trash', score: trashScore, reason: 'Known trash: it can no longer be played.' };
            }
            // A trash clue to me earlier, while this same card was my chop, was given to keep me off
            // it: it's worth keeping. Discard the next oldest unclued card instead (the chop moves).
            if (a.cardOrder === myChop && chopProtected) {
                return { action: a, kind: 'bad-discard', score: 5, reason: screamedChop(state, me)
                        ? `${playerName((me - 1 + n) % n)}'s scream discard told you this chop card matters: keep it and discard your next oldest card.`
                        : `A trash clue earlier told you this chop card matters: don't discard it.` };
            }
            if (chopProtected && a.cardOrder === nextChop) {
                const missing = state.config.maxClueTokens - state.clueTokens;
                return {
                    action: a,
                    kind: 'discard-chop',
                    score: 25 + 5 * missing,
                    reason: `Your chop was protected by ${screamedChop(state, me) ? `${playerName((me - 1 + n) % n)}'s scream discard` : 'the earlier trash clue'}, so the chop moves: discard your next oldest unclued card (${state.clueTokens} left).`,
                };
            }
            if (a.cardOrder === myChop) {
                const missing = state.config.maxClueTokens - state.clueTokens;
                // My chop could be a last copy, unless something tells me it isn't (like nobody saving it).
                const w = info.cands.reduce((t, c) => t + c.weight, 0);
                const pCrit = w > 0 ? info.cands.filter((c) => isCritical(state, c.id) && !isTrash(state, c.id)).reduce((t, c) => t + c.weight, 0) / w : 0;
                return {
                    action: a,
                    kind: 'discard-chop',
                    score: 25 + 5 * missing - Math.round(30 * pCrit),
                    reason: `Discard your oldest unclued card to get a clue back (${state.clueTokens} left).` +
                        (pCrit === 0 && notSavedByPrevious(state, me, a.cardOrder) ? ` ${playerName((me - 1 + state.config.numPlayers) % state.config.numPlayers)} could have saved it and didn’t, so it isn’t a last copy.` : ''),
                };
            }
            // Gentleman's discard: I know this card exactly and it's playable, and a teammate holds the
            // only other copy as their newest unclued card: discard mine, get a clue back, they play theirs.
            const gk = state.knowledge[a.cardOrder];
            if (gk.clued && gk.possibleSuits.length === 1 && gk.possibleRanks.length === 1 && state.clueTokens < state.config.maxClueTokens) {
                const gid = { suit: gk.possibleSuits[0], rank: gk.possibleRanks[0] };
                const holders = state.hands.flatMap((h, q) => q === me ? [] : h.filter((x) => sameId(state.cards[x], gid)).map((x) => ({ q, x })));
                const only = holders.length === 1 ? holders[0] : null;
                if (isPlayable(state, gid) && only !== null && !state.knowledge[only.x].clued && only.x === newestUnclued(state, only.q) &&
                    !COMMITTED.has(only.x) && !state.hands[only.q].some((x) => state.knowledge[x].clued &&
                    state.knowledge[x].possibleSuits.includes(gid.suit) && state.knowledge[x].possibleRanks.includes(gid.rank))) {
                    return {
                        action: a,
                        kind: 'gentleman',
                        // Better than playing it when clues are short: same card played, plus a clue back.
                        score: state.clueTokens <= 3 ? 82 : 70,
                        reason: `Gentleman's discard: ${playerName(only.q)} has the other ${cardName(gid)} as their newest card. Discard yours to get a clue back (${state.clueTokens} left); they'll blind-play theirs.`,
                    };
                }
            }
            // Sarcastic (duplicate) discard: my clued card is a still-needed card that a teammate holds
            // unclued as their newest card. Throwing mine away tells them theirs is it (they keep it),
            // and gets a clue back without risking my chop.
            if (state.knowledge[a.cardOrder].clued && !OFF.has('sarcgive') && state.clueTokens < state.config.maxClueTokens &&
                info.cands.length === 1 && LOOKAHEAD_DEPTH === 0) {
                const id = info.cands[0].id;
                if (!isPlayable(state, id) && !isTrash(state, id)) {
                    const after = applyAction(state, a);
                    const reads = [];
                    for (let q = 0; q < n; q++) {
                        if (q === me)
                            continue;
                        const x = newestUnclued(after, q);
                        if (x === null)
                            continue;
                        const told = duplicateTold(after, q, x, [q]);
                        if (told && sameId(told, id))
                            reads.push({ q, x, right: sameId(after.cards[x], id) });
                    }
                    const wrong = reads.find((r) => !r.right);
                    const right = reads.filter((r) => r.right);
                    if (!wrong && right.length === 1) {
                        const missing = state.config.maxClueTokens - state.clueTokens;
                        return { action: a, kind: 'sarcastic', score: Math.min(70, 40 + 5 * missing + (isCritical(after, id) ? 5 : 0)),
                            reason: `Sarcastic discard: ${playerName(right[0].q)} holds the other ${cardName(id)} as their newest card. Throwing your clued copy away tells them theirs is it, so they keep it, and you get a clue back (${state.clueTokens} left) without touching your chop.` };
                    }
                }
            }
            if (state.knowledge[a.cardOrder].clued) {
                if (myChop === null && info.pPlay < 1) {
                    // Every card is clued: lose the least useful one. Not just the oldest: a card I know is
                    // needed soon costs more than one that may be a far-off duplicate (4p rainbow seed 237:
                    // P3 threw its yellow 3, two plays away, over a red 1/2 and a blue 2/3/4).
                    const cost = (o) => {
                        const cs = mine.get(o).cands;
                        const w = cs.reduce((t, c) => t + c.weight, 0) || 1;
                        const part = (f) => cs.filter((c) => f(c.id)).reduce((t, c) => t + c.weight, 0) / w;
                        const useful = part((id) => !isTrash(state, id));
                        const crit = part((id) => !isTrash(state, id) && isCritical(state, id));
                        const soon = part((id) => !isTrash(state, id) && id.rank - (state.stacks[id.suit] ?? 0) <= 2);
                        return 3 * crit + useful + soon;
                    };
                    const cands = [...state.hands[me]].reverse().filter((o) => mine.get(o).pPlay < 1);
                    const pick = OFF.has('cheapdisc') ? cands[0] : cands.reduce((b, o) => (b === undefined || cost(o) < cost(b) - 1e-9 ? o : b), undefined);
                    if (a.cardOrder === pick) {
                        return { action: a, kind: 'discard-chop', score: 10, reason: 'Every card is clued; discard the one least likely to be needed soon.' };
                    }
                }
                return { action: a, kind: 'bad-discard', score: -30, reason: 'Throws away a clued card.' };
            }
            return {
                action: a,
                kind: 'bad-discard',
                score: 0,
                reason: 'Out of order: the convention discards the oldest unclued card.',
            };
        }
        // Clue.
        const t = a.target;
        const after = applyAction(state, a);
        const r = readClue(state, after, t, a.clue, [me]);
        const who = playerName(t);
        const label = `${clueName(a.clue)} to ${who}`;
        const distance = (t - me + n) % n; // 1 = next player
        if (r.focus === null) {
            // A fill-in that turns a clued card into a known play is worth a play clue
            // (game 3 move 38: purple to P3 for the saved purple 5).
            const sure = (g, o) => { const c = knowledgeCandidates(g, o, [t]); return c.length > 0 && c.every((x) => isPlayable(g, x.id)); };
            const thought = (o) => { const c = cardCandidates(state, o, t, notes, [t, me]); return c.length > 0 && c.every((x) => isPlayable(state, x.id)); };
            // Or pins it through what the clue said: 4 on a yellow play-clue focus → the other yellow is the 3 (g4).
            let na;
            const sureAfter = (o) => {
                if (sure(after, o))
                    return true;
                if (OFF.has('fpromise') || OFF.has('fpgive'))
                    return false;
                // The clue must teach something: a repeat is a tempo clue, read another way.
                if (!after.hands[t].some((x) => knowledgeCandidates(after, x, [t]).length < knowledgeCandidates(state, x, [t]).length))
                    return false;
                if (!na) {
                    const prevV = VIEWER, prevC = COMMITTED;
                    try {
                        na = analyzeGame(after, t);
                    }
                    finally {
                        VIEWER = prevV;
                        COMMITTED = prevC;
                    }
                }
                const c = cardCandidates(after, o, t, na, [t, me]);
                if (CAND_TAG.v !== 'fpromise')
                    return false;
                return c.length > 0 && c.every((x) => isPlayable(after, x.id)) && c.every((x) => sameId(x.id, after.cards[o]));
            };
            const madePlay = hasKnownPlay(t) ? undefined : after.hands[t].find((o) => state.knowledge[o].clued && !sure(state, o) && !thought(o) && sureAfter(o));
            if (madePlay !== undefined) {
                return {
                    action: a,
                    kind: 'play-clue',
                    score: state.clueTokens <= 2 ? 72 : 64,
                    reason: `${label} re-touches a clued card and pins it down: it's the ${cardName(state.cards[madePlay])}, which plays now.`,
                };
            }
            // A repeat that teaches nothing and lands on one saved card reads as "play it" (see
            // analyzeGame): good if it is playable, a misplay or a blind bridge if not.
            if (!OFF.has('tempo')) {
                const touched = after.hands[t].filter((o) => after.knowledge[o].clued && state.knowledge[o].clued);
                const same = touched.every((o) => knowledgeCandidates(state, o, [t]).length === knowledgeCandidates(after, o, [t]).length);
                const saved = touched.filter((o) => { const nt = notes.get(o); return nt !== undefined && nt.meaning !== 'play'; });
                if (same && saved.length === 1) {
                    const c = state.cards[saved[0]];
                    if (isPlayable(state, c) && !hasKnownPlay(t)) {
                        return { action: a, kind: 'play-clue', score: state.clueTokens <= 2 ? 70 : 62,
                            reason: `${label} repeats the clue on their saved ${cardName(c)}: a repeat teaches nothing new, so it says play it, and it's playable now.` };
                    }
                    // The end-game gamble (g3 move 54): every missing card is either someone's newest
                    // (they bridge it) or one I can't see anywhere, so it's in my hand or the deck. If it's
                    // mine, the others see it and clue me; if it's in the deck, someone blind-plays for it
                    // and strikes. Worth it near the end, at even odds or better, with a strike to spare.
                    const gamble = (() => {
                        if (OFF.has('gamble') || state.drawPile.length > n || state.strikes >= state.config.maxStrikes - 1)
                            return null;
                        const top = state.stacks[c.suit] ?? 0;
                        const seen = visibleCounts(state, [me]);
                        const myUnknown = state.hands[me].filter((o) => !state.knowledge[o].clued);
                        let unseen = 0, p = 1;
                        for (let rank = top + 1; rank < c.rank; rank++) {
                            const id = { suit: c.suit, rank: rank };
                            const holder = state.hands.findIndex((h, q) => q !== me && h.some((x) => sameId(state.cards[x], id)));
                            if (holder >= 0) {
                                const x = state.hands[holder].find((y) => sameId(state.cards[y], id));
                                if (holder === t || !isBridgeSource(state, holder, x))
                                    return null;
                                continue;
                            }
                            if (copiesOf(state.config, c.suit, rank) - (seen.get(idKey(id)) ?? 0) <= 0)
                                return null; // all gone
                            const could = myUnknown.filter((o) => knowledgeCandidates(state, o, [me]).some((k) => sameId(k.id, id))).length;
                            if (could === 0)
                                return null;
                            unseen++;
                            p *= could / (could + state.drawPile.length);
                        }
                        return unseen > 0 && p >= 0.5 ? p : null;
                    })();
                    if (gamble !== null) {
                        return { action: a, kind: 'play-clue', score: Math.round(60 + 12 * gamble) + (JSON.stringify(notes.get(saved[0]).clue) === JSON.stringify(a.clue) ? 2 : 0), // the same clue again reads clearest
                            reason: `${label} repeats the clue on their saved ${cardName(c)}: a repeat says play it. The cards it needs are someone's newest, or one you can't see anywhere, so it's in your hand (they'll clue you) or the deck (someone strikes). Near the end, at ${Math.round(gamble * 100)}% odds, that's worth it.` };
                    }
                    if (!isPlayable(state, c)) {
                        return { action: a, kind: 'bad-clue', score: -30,
                            reason: `${label} repeats the clue on their saved ${cardName(c)}, which reads as "play it", but it isn't playable yet: someone would blind-play for it.` };
                    }
                }
            }
            // Near the end, a harmless clue is a stall: it doesn't draw, so the team gets more turns
            // before the final round.
            if (state.drawPile.length > 0 && state.drawPile.length <= n && !OFF.has('stall')) {
                return {
                    action: a,
                    kind: 'stall',
                    // Above a chop discard (which draws), below any real play clue.
                    score: Math.max(52, Math.min(58, 50 + 2 * state.clueTokens)),
                    reason: `${label} only re-touches clued cards, which is the point: near the end a clue doesn't draw a card, so the deck lasts longer.`,
                };
            }
            return {
                action: a,
                kind: 'fill-in-clue',
                score: 12,
                reason: `${label} only re-touches clued cards: extra info, nothing new to act on.`,
            };
        }
        const focus = state.cards[r.focus];
        const focusName = cardName(focus);
        // The bluff seat acts before the receiver. If they don't bluff, bluff-only
        // options drop away and the receiver acts on what's left.
        const bluffing = r.bluffSeat !== null && r.bluffOnly.some((x) => sameId(x, focus));
        if (bluffing) {
            const seat = r.bluffSeat;
            const seatCard = state.cards[newestUnclued(state, seat)];
            const needed = { suit: focus.suit, rank: ((state.stacks[focus.suit] ?? 0) + 1) };
            // The seat won't blind-play if one of their clued cards could be the missing card.
            const trashBluff = isTrash(state, focus);
            // The blind card is already clued in someone else's hand: the bluff gains no play, and
            // it turns the clued copy into trash that its holder still thinks is playable.
            const dupHolder = alreadyClued(seatCard, -1);
            if (dupHolder >= 0) {
                return {
                    action: a,
                    kind: 'bad-clue',
                    score: -40,
                    reason: `${label} would make ${playerName(seat)} blind-play the ${cardName(seatCard)}, which ` +
                        `${playerName(dupHolder)} already holds clued: no new play, and their copy becomes trash.`,
                };
            }
            // If the blind card could connect to what the receiver might hold (a red 1 under a clued
            // 2 that could be red), they'd read it as a finesse, not a bluff.
            const connects = r.allowed.find((x) => x.suit === seatCard.suit && x.rank === seatCard.rank + 1 && !sameId(x, focus));
            if (connects) {
                return {
                    action: a,
                    kind: 'bad-clue',
                    score: -40,
                    reason: `${label} would make ${playerName(seat)} blind-play the ${cardName(seatCard)}, and then ${who} would ` +
                        `read the ${focusName} as the ${cardName(connects)}.`,
                };
            }
            // A trash bluff only works if the receiver can't read their card as a useful one-away card
            // after the bluff (a green clue on a dead green 1 reads as a green 3). A 1 clue can't be one away.
            // After a bluff the reader keeps only one-away readings when there are any (any kind).
            const oneAwayRead = OFF.has('bluff1') ? undefined : r.allowed.find((x) => !isTrash(after, x) && x.rank === (after.stacks[x.suit] ?? 0) + 2);
            if (trashBluff && (r.bluffOnly.some((x) => !isTrash(after, x)) || oneAwayRead)) {
                const shown = r.bluffOnly.find((x) => !isTrash(after, x)) ?? oneAwayRead;
                return {
                    action: a,
                    kind: 'bad-clue',
                    score: -40,
                    reason: `${label} lands on trash, but after the bluff ${who} would read the ${focusName} as a useful card ` +
                        `one away from playable (like the ${cardName(shown)}), not as trash.`,
                };
            }
            const seatHasIt = !trashBluff && state.hands[seat].some((x) => state.knowledge[x].clued &&
                cardCandidates(state, x, seat, notes, [seat, me]).some((c) => sameId(c.id, needed)));
            if (!seatHasIt) {
                const seatChop = chopOf(state, seat);
                // Discard management: the bluff keeps the next player busy, so they don't discard a
                // useful chop card. That's only possible now, while a known play of mine can wait.
                // Not if the blind card could be one of my own clued cards: it would make mine dead.
                const mineToo = state.hands[me].some((o) => state.knowledge[o].clued && knowledgeCandidates(state, o, [me]).some((c) => sameId(c.id, seatCard)));
                const seatChopCard = seatChop === null ? null : state.cards[seatChop];
                const busy = seatChopCard !== null && !wontDiscard(seat) && !mineToo &&
                    (exposedChop(state, seat) || (isCritical(state, seatChopCard) && !isTrash(state, seatChopCard)));
                return {
                    action: a,
                    kind: 'bluff-clue',
                    // The seat's blind play is a play now, like a direct play clue (70), plus the
                    // receiver learns their card is one away: worth a little more than cluing the play.
                    score: 
                    // Busy: like a play clue that keeps them busy (which ranks just above a save), plus the
                    // receiver learns something.
                    (busy ? 95 : 74 + (distance === 1 ? 2 : 0)) +
                        (isCritical(state, focus) ? 2 : 0) +
                        // The blind play also rescues a last copy sitting on the seat's chop.
                        (seatChop === newestUnclued(state, seat) && isCritical(state, seatCard) ? 10 : 0) -
                        // Prefer a clean bluff: other touched cards only muddy what the receiver learns.
                        (r.newlyTouched.length - 1),
                    reason: `${label} is a bluff: ${playerName(seat)} will blind-play their newest card (the ${cardName(seatCard)}), ` +
                        (trashBluff
                            ? `and ${who} then knows the clued card is trash (the ${focusName}).`
                            : `and ${who} then knows the ${focusName} is one away from playable.`) +
                        (busy ? ` It also keeps ${playerName(seat)} from discarding the ${cardName(state.cards[seatChop])}; your own plays can wait.` : ''),
                };
            }
        }
        // Options that wait on the receiver's own clued cards sort themselves out once those are played.
        const direct = r.allowed.filter((x) => !r.bluffOnly.some((b) => sameId(b, x)) && (isPlayable(after, x) || !isOwnBridgeable(after, x, t, false, r.newlyTouched)));
        // Rule 3: a direct reading beats one that waits on clued cards elsewhere.
        const directReads = r.explanations.filter((e) => e.kind === 'direct').map((e) => e.id);
        const receiverWillPlay = direct.length > 0 && direct.every((x) => isPlayable(after, x));
        // A bridge reading from someone after the receiver makes them wait (reverse): not a direct play.
        const reverseWait = r.explanations.some((e) => e.kind === 'bridge');
        const readsAsDirectPlay = receiverWillPlay ||
            (isPlayable(state, focus) && !reverseWait && directReads.length > 0 && directReads.every((x) => isPlayable(after, x)) &&
                receiverSeesPlay(after, r.focus, t));
        // Not a strike if their own clued cards bridge it: they play those first.
        // Players between the giver and the receiver can bridge it before the receiver's turn.
        const seatsBefore = Array.from({ length: distance - 1 }, (_, i) => (me + 1 + i) % n);
        const bridgedFirst = isBridgeable(state, focus, [...Array(n).keys()].filter((q) => !seatsBefore.includes(q)));
        // The play the receiver expects is a card this same clue pinned on an older clued card
        // (g2 move 19: a 4 clue makes a known blue the blue 4): they play that one, not the focus.
        const everyone = [...Array(n).keys()];
        // Also by elimination (g2 move 42: a 5 clue that misses a purple 4-or-5 makes it the purple 4).
        // Judged by the receiver's own read (conventions included), before and after the clue.
        const pinnedOrders = [];
        const pinnedPlays = [];
        const misPinned = [];
        {
            const mine = state.hands[t].filter((o) => o !== r.focus && state.knowledge[o].clued);
            if (mine.length > 0 && LOOKAHEAD_DEPTH === 0) {
                const prevV = VIEWER, prevC = COMMITTED;
                try {
                    const nb = receiverNotes(state, t);
                    for (const o of mine) {
                        if (cardCandidates(state, o, t, nb).every((c) => isPlayable(state, c.id)))
                            continue; // already a known play
                        // The older notes still hold after the clue; only its knowledge is new.
                        const c = cardCandidates(after, o, t, nb);
                        if (c.length > 0 && c.every((x) => sameId(x.id, c[0].id)) && isPlayable(after, c[0].id)) {
                            // A pin on the wrong card is a misplay, not a play (g4 turn 37: 4 to P2 "pins" their purple 5 as the 3).
                            if (!OFF.has('pinreal') && !sameId(c[0].id, state.cards[o])) {
                                misPinned.push(o);
                                continue;
                            }
                            pinnedOrders.push(o);
                            pinnedPlays.push(c[0].id);
                        }
                    }
                }
                finally {
                    VIEWER = prevV;
                    COMMITTED = prevC;
                }
            }
        }
        // Good touch: a reading that copies a card clued in another hand doesn't count.
        const cluedOther = (id) => after.hands.some((h, q) => q !== t &&
            h.some((x) => after.knowledge[x].clued && sameId(after.cards[x], id)));
        // The focus's own playable readings (if any) must all be the pinned card or clued elsewhere.
        // With no playable reading of the focus at all, only a 5 clue counts: 5s are simply kept,
        // so nobody reads the touched card as waiting on a bridge.
        const playsPinned = pinnedPlays.length > 0 &&
            (direct.length > 0 || (a.type === 'clue' && a.clue.kind === 'rank' && a.clue.rank === 5)) &&
            direct.every((x) => pinnedPlays.some((p) => sameId(p, x)) || cluedOther(x));
        // Only when the receiver's own read agrees: none of the new cards looks playable to them.
        const receiverAgrees = () => {
            const prevV = VIEWER, prevC = COMMITTED;
            try {
                const ns = analyzeGame(after, t);
                return r.newlyTouched.every((x) => cardCandidates(after, x, t, ns).every((c) => !isPlayable(after, c.id)));
            }
            finally {
                VIEWER = prevV;
                COMMITTED = prevC;
            }
        };
        // ...and, simulated to their turn (others moving as the bot would), they actually play a pinned card.
        const receiverPlaysPin = () => {
            LOOKAHEAD_DEPTH++;
            const prevV = VIEWER, prevC = COMMITTED;
            try {
                let sim = after;
                while (sim.status === 'ongoing' && sim.currentPlayer !== t)
                    sim = applyAction(sim, recommend(sim)[0].action);
                if (sim.status !== 'ongoing')
                    return false;
                // They know it's a play (they may still do something more urgent first), or they'd
                // gentleman's-discard it so a teammate plays their copy.
                const ranked = recommend(sim);
                const top = ranked[0];
                // ...and the clue doesn't make them blind-play an unclued card first (they'd read the
                // touched card as waiting on a bridge).
                if (top && top.action.type === 'play' && !sim.knowledge[top.action.cardOrder].clued)
                    return false;
                return ranked.some((m) => m.score > 0 && (m.action.type === 'play' || (m.action.type === 'discard' && m.kind === 'gentleman')) &&
                    pinnedOrders.includes(m.action.cardOrder) && (m.kind === 'play' || m.kind === 'gentleman'));
            }
            finally {
                LOOKAHEAD_DEPTH--;
                VIEWER = prevV;
                COMMITTED = prevC;
            }
        };
        const pinnedFillIn = playsPinned && LOOKAHEAD_DEPTH === 0 && receiverAgrees() && receiverPlaysPin();
        if (receiverWillPlay && !pinnedFillIn && !isPlayable(state, focus) && !bridgedFirst && !isOwnBridgeable(state, focus, t, true, r.newlyTouched)) {
            return {
                action: a,
                kind: 'bad-clue',
                score: -60,
                reason: `${who} would play the ${focusName} right away and strike.`,
            };
        }
        // At max clues you can't discard. A 5 clue off the chop can't be a play (a 5 needs the
        // whole suit below it) or a save, so nobody acts on it: a safe stall that marks the 5s.
        if (r.unclear && state.clueTokens >= state.config.maxClueTokens && a.clue.kind === 'rank' && a.clue.rank === 5 &&
            r.focus !== chopOf(state, t)) {
            return {
                action: a,
                kind: 'stall',
                score: 5,
                reason: `At ${state.clueTokens} clues you can't discard. A 5 off the chop can't be a play or a save, so ${who} reads it as a stall: nothing to do, but the 5s are marked.`,
            };
        }
        // A clue that only touches cards the receiver can tell are trash gives them something to
        // discard other than a last copy (or useful card) on their chop, and the discard gets the
        // clue back. When clues are scarce that beats spending one on a play.
        {
            const tc = chopOf(state, t);
            const allTrash = r.newlyTouched.length > 0 && r.newlyTouched.every((o) => {
                const c = knowledgeCandidates(after, o, [t]);
                return c.length > 0 && c.every((x) => isTrash(after, x.id));
            });
            // It tells whoever holds the unique card it points at to play their newest card: only fine
            // if that card is their newest.
            const tellAfter = allTrash && after.currentPlayer === t && after.status === 'ongoing' ? uniqueTold(applyAction(after, { type: 'discard', cardOrder: r.newlyTouched[0] }), after.history.length - 1) : null;
            const misTell = tellAfter !== null && state.hands.some((h, q) => q !== t && h.some((x) => sameId(state.cards[x], tellAfter) && !state.knowledge[x].clued && x !== newestUnclued(state, q)));
            if (misTell) {
                return { action: a, kind: 'bad-clue', score: -30, reason: `${who} would read it as trash, and that tells the holder of the ${cardName(tellAfter)} to blind-play their newest card, which isn't it.` };
            }
            // Not when they already hold a card they know is trash: they'd throw that before their chop
            // anyway (3p seed 5020 turn 26: P2 already knew its two purples were dead).
            const knowsTrash = !OFF.has('hastrash') && state.hands[t].some((o) => {
                const c = knowledgeCandidates(state, o, [t]);
                return c.length > 0 && c.every((x) => isTrash(state, x.id));
            });
            if (allTrash && !knowsTrash && distance === 1 && tc !== null && !r.newlyTouched.includes(tc) && !hasKnownPlay(t) && !chopIsProtected(state, t) &&
                (isCritical(state, state.cards[tc]) || exposedChop(state, t)) && !isTrash(state, state.cards[tc])) {
                return {
                    action: a,
                    kind: 'trash-clue',
                    // The clue they win back lets the player after them bluff out a playable card.
                    score: (state.clueTokens <= 1 ? 92 : 82) + (bluffAfter(t) ? 5 : 0),
                    reason: `${who} can tell the ${cardName(focus)} is trash, so they'll discard it instead of the ${cardName(state.cards[tc])} on their chop, and get the clue back` +
                        (bluffAfter(t) ? `, which ${playerName((t + 1) % n)} can use to bluff out ${playerName((t + 2) % n)}'s ${cardName(state.cards[newestUnclued(state, (t + 2) % n)])}.` : '.'),
                };
            }
        }
        if (misPinned.length > 0) {
            const o = misPinned[0];
            return { action: a, kind: 'bad-clue', score: -40,
                reason: `${label} makes ${who} read their clued ${cardName(state.cards[o])} as a play, and it isn't one: a strike.` };
        }
        // A fill-in that pins an older clued card to a play: they play that card, and the new card
        // it touches is a useful card kept (good touch), not a misread.
        if (pinnedFillIn && !isTrash(state, focus) && !pinnedPlays.some((p) => sameId(p, focus))) {
            const pin = pinnedPlays[0];
            return {
                action: a,
                kind: 'play-clue',
                // Below a clean play clue: it spends a clue on a card the receiver half-knew already.
                score: 58,
                reason: `${label} turns ${who}'s clued card into the ${cardName(pin)}: they can play it right away. The ${focusName} it touches is kept for later.`,
            };
        }
        if (r.ladder) {
            // The giver checks the ladder: each seat's newest card must be playable as the stacks grow.
            const stacks = { ...after.stacks };
            let ok = !isTrash(state, focus) && !isPlayable(state, focus);
            const got = [];
            for (const s of r.ladder) {
                if (!ok)
                    break;
                const x = newestUnclued(after, s);
                if (x === null || COMMITTED.has(x)) {
                    ok = false;
                    break;
                }
                const c = after.cards[x];
                if (c.rank !== (stacks[c.suit] ?? 0) + 1) {
                    ok = false;
                    break;
                }
                stacks[c.suit] = c.rank;
                got.push(`${playerName(s)}'s ${cardName(c)}`);
            }
            return ok
                ? { action: a, kind: 'play-clue', score: 55 + 12 * got.length,
                    reason: `Ladder: ${label} has no bridge anyone can see, so each player from your left through ${who} blind-plays their newest card: ${got.join(', ')} all play.` }
                : { action: a, kind: 'bad-clue', score: -60,
                    reason: `Ladder: ${label} would make each player from your left through ${who} blind-play their newest card, and one of them isn't playable.` };
        }
        // Two-clue plan: one color clue on the next few cards of a suit whose newest isn't the first of
        // them. They'd read the newest as the next card (the clue's focus), so it needs a fix clue, but no
        // single clue marks them all correctly. Fine when someone gets a turn, with a clue to give,
        // before the receiver could act on it (g4 move 2: yellow on P3's 4, 3, 2; P2 moves before P3).
        if (!OFF.has('twoclue') && a.clue.kind === 'suit' && r.newlyTouched.length >= 2 && distance >= 2 && after.clueTokens >= 1) {
            const suit = a.clue.suit;
            let top = state.stacks[suit] ?? 0;
            for (let grew = true; grew;) {
                grew = false;
                for (const [q, hand] of state.hands.entries())
                    for (const o of hand) {
                        if (q === me || q === t || !state.knowledge[o].clued)
                            continue;
                        const c = state.cards[o];
                        if (c.suit === suit && c.rank === top + 1) {
                            top++;
                            grew = true;
                        }
                    }
            }
            const actual = r.newlyTouched.map((o) => state.cards[o]);
            const ranks = actual.map((c) => c.rank).sort((x, y) => x - y);
            const isRun = actual.every((c) => c.suit === suit) && ranks.every((rk, i) => rk === top + 1 + i);
            const first = { suit, rank: (top + 1) };
            if (isRun && !sameId(focus, first)) {
                const chopToo = r.newlyTouched.includes(chopOf(state, t) ?? -1);
                const runName = [...actual].sort((x, y) => x.rank - y.rank).map(cardName).join(', ');
                let score = 40 + 6 * actual.length - 6 + (chopToo ? 4 : 0);
                let extra = '';
                // The fix can be free: the holder of the card below the run knows it's playable and moves
                // before them; holding it a turn tells them their leading card isn't next (g2 move 32:
                // P2 holds the purple 2 between P1 and P0).
                const belowId = { suit, rank: top };
                // (Only when it also saves their chop: otherwise a plain clue can wait for a cleaner moment.)
                const delayer = OFF.has('delaygive') || top < 1 || !r.newlyTouched.includes(chopOf(state, t) ?? -1) ? -1 : state.hands.findIndex((h, q) => q !== me && q !== t &&
                    ((q - me + n) % n) < distance && (state.stacks[suit] ?? 0) === top - 1 &&
                    h.some((o) => state.knowledge[o].clued && state.knowledge[o].possibleSuits.length === 1 && sameId(state.cards[o], belowId)));
                if (delayer >= 0) {
                    score = 62 + 6 * actual.length + (chopToo ? 4 : 0);
                    extra = ` No fix clue needed: ${playerName(delayer)} holds the ${cardName(belowId)} a turn, and that delay tells ${who} their leading card isn't next.`;
                }
                // It also saves their chop, which they're about to discard, and no single clue could: then
                // it's a save that happens to take two clues (g2 move 12: P1's yellow 3; a 3 clue would
                // make P1 play the green 3, and yellow touches the 4 too).
                const chop = chopOf(state, t);
                if (delayer < 0 && !OFF.has('twosave') && chopToo && chop !== null && after.clueTokens >= 2 && !IN_TWOSAVE && !isTrash(state, state.cards[chop]) && !wontDiscard(t) && !chopIsProtected(state, t)) {
                    const cc = state.cards[chop];
                    const alts = [{ kind: 'rank', rank: cc.rank },
                        ...clueableSuits(state.config).map((x) => ({ kind: 'suit', suit: x }))]
                        .filter((c) => actionKey({ type: 'clue', target: t, clue: c }) !== actionKey(a) && clueTouches(state, t, c).includes(chop));
                    IN_TWOSAVE = true;
                    let clean = false;
                    try {
                        clean = alts.some((c) => scoreAction({ type: 'clue', target: t, clue: c }).score >= 40);
                    }
                    finally {
                        IN_TWOSAVE = false;
                    }
                    if (!clean) {
                        score = 76 + 3 * actual.length;
                        extra = ` It also saves the ${cardName(cc)} on ${who}'s chop before they discard it, and no single clue could.`;
                    }
                }
                return { action: a, kind: 'play-clue', score,
                    reason: `${label} marks the ${runName}, the next cards of the suit, but ${who} will read their newest (the ${focusName}) as the ${cardName(first)}: ` +
                        (delayer >= 0 ? 'no single clue marks them all in order.' : `a two-clue plan, since no single clue marks them all in order. Someone moves before ${who} and can give the fix.`) + extra };
            }
        }
        if (r.unclear || !r.allowed.some((x) => sameId(x, focus))) {
            return {
                action: a,
                kind: 'bad-clue',
                score: -25,
                reason: `${who} would focus the ${focusName}, but the clue doesn't fit a play or a save.`,
            };
        }
        if (isTrash(state, focus)) {
            return { action: a, kind: 'bad-clue', score: -25, reason: `${label} focuses a ${focusName}, which is trash.` };
        }
        // After the opening, other 1s touched with the focus are read as copies of it, so they get
        // thrown away once it plays. Don't touch a different useful 1 that way.
        if (!early && a.clue.kind === 'rank' && a.clue.rank === 1) {
            const misread = r.newlyTouched.find((o) => o !== r.focus && !sameId(state.cards[o], focus) && !isTrash(state, state.cards[o]));
            if (misread !== undefined) {
                return {
                    action: a,
                    kind: 'bad-clue',
                    score: isCritical(state, state.cards[misread]) ? -55 : -20,
                    reason: `${who} would read the ${cardName(state.cards[misread])} as another ${focusName} and throw it away later.`,
                };
            }
        }
        if (isSave(state, r.meaning, a.clue, focus) && !isPlayable(state, focus)) {
            // Not urgent if they have a play, or known trash to throw away before their chop.
            const knownTrash = state.hands[t].some((o) => {
                const c = cardCandidates(state, o, t, notes, [t, me]);
                return c.length > 0 && c.every((x) => isTrash(state, x.id));
            });
            // Nor if they have a bluff to give with the clue I'd leave them: the player after them
            // shows a playable newest card that nothing promises.
            const afterT = (t + 1) % n;
            const bluffNw = afterT === me ? null : newestUnclued(state, afterT);
            // A clue I spend elsewhere would leave them none, so they need two now (benchmark s5003).
            const tCanBluff = state.clueTokens >= (OFF.has('bluff2') ? 1 : 2) && bluffNw !== null && isPlayable(state, state.cards[bluffNw]) &&
                !COMMITTED.has(bluffNw) && !state.hands.some((h) => h.some((x) => state.knowledge[x].clued && sameId(state.cards[x], state.cards[bluffNw])));
            const willDiscard = !wontDiscard(t) && !playsUnlessIBridge(t) && !knownTrash && !tCanBluff && !chopIsProtected(state, t) && !screamedChop(state, t);
            const urgent = distance === 1 && willDiscard;
            // On the last clue, waiting is a gamble: if anyone before them spends it, nobody can save it
            // and they have to discard (g4 turn 34: the rainbow 2 on P0's chop).
            // With five players someone in between usually saves it or gets the clue back first (benchmarks: r5 drops).
            const lastClue = !urgent && !OFF.has('lastsave') && n <= 4 && distance > 1 && state.clueTokens === 1 && willDiscard;
            // Saving more last copies with the same clue is worth more.
            const alsoCritical = r.newlyTouched.filter((o) => o !== r.focus && isCritical(state, state.cards[o]));
            return {
                action: a,
                kind: 'save',
                // Save only when it's needed: a save that isn't urgent could be read as a play clue,
                // and it can wait until they're actually about to discard.
                score: (urgent ? 90 : lastClue ? 66 : 20 - 5 * distance) + 3 * alsoCritical.length,
                reason: `${label} saves the ${focusName} on their chop. It's the last copy` +
                    (urgent ? ', and they are about to discard.' : lastClue
                        ? `. This is the last clue: if anyone spends it before ${who}'s turn, nobody can save it and they'll have to discard.` : knownTrash
                        ? ', but they have known trash to throw away first, so the save can wait.'
                        : tCanBluff && distance === 1 && !hasKnownPlay(t)
                            ? `, but they have a bluff to give on ${playerName(afterT)}'s ${cardName(state.cards[bluffNw])} instead of discarding, so the save can wait.`
                            : ', but they won’t discard it yet, so the save can wait.') +
                    (alsoCritical.length > 0
                        ? ` It also protects the ${alsoCritical.map((o) => cardName(state.cards[o])).join(' and ')}, also last copies.`
                        : ''),
            };
        }
        if (a.clue.kind === 'rank' && a.clue.rank === 1 && early) {
            const dead = r.newlyTouched.find((o) => !isPlayable(state, state.cards[o]) ||
                // Another copy is already clued, or touched by this same clue: one of them will strike.
                alreadyClued(state.cards[o], o) >= 0 ||
                // Two copies of a playable 1 in this clue: the second one needs a fix later, best folded
                // into a clue that also does something (Jordan, seed 5003 turn 1: 1 to P1 over red to P1).
                // Opt-in (WR_ON=dup1) until the bot reliably gives that fix: without it, the second 1 strikes
                // (4p seed 402) and benchmarks drop.
                (!ON.has('dup1') || !isPlayable(state, state.cards[o])) && r.newlyTouched.some((x) => x !== o && sameId(state.cards[x], state.cards[o])));
            if (dead !== undefined) {
                return { action: a, kind: 'bad-clue', score: -55,
                    reason: `${label} also touches the ${cardName(state.cards[dead])}. In the opening every 1 a 1 clue touches gets played: a strike.` };
            }
        }
        if (!OFF.has('positional') && positionalMarks(state, t, [t, me]).has(r.focus)) {
            return { action: a, kind: 'duplicate-clue', score: 5,
                reason: `A positional discard already told ${who} the ${focusName} plays.` };
        }
        if (comingAsBridge(state, notes, r.focus)) {
            return {
                action: a,
                kind: 'duplicate-clue',
                score: 5,
                reason: `The ${focusName} is already on its way: ${who} will blind-play it to bridge an earlier clue.`,
            };
        }
        const holder = alreadyClued(focus, r.focus);
        // Endgame: a second copy redistributes the play. Its clued holder has another play to make
        // first, so giving the other copy to someone else gets both played in time (g1 move 56: red to
        // P2's red 4 while P1, holding the clued red 4, plays its rainbow 5).
        const spread = !OFF.has('spread') && holder >= 0 && holder !== t && state.drawPile.length <= n &&
            !isTrash(state, focus) && hasKnownPlay(holder) &&
            !state.hands[holder].some((o) => state.knowledge[o].clued && sameId(state.cards[o], focus) && hasKnownPlayCard(holder, o));
        if (holder >= 0 && !spread) {
            return {
                action: a,
                kind: 'duplicate-clue',
                score: 5,
                reason: `The ${focusName} is already clued in ${holder === t ? 'the same hand' : `${playerName(holder)}'s hand`}.`,
            };
        }
        const playable = isPlayable(state, focus);
        const selfNewest = bridgeSlot(after, t);
        // A self-bridge only works when the receiver plays right after you: anyone in between can't
        // see their own hand, so they'd think the missing card might be theirs and blind-play it.
        const selfOk = 
        // Players in between see the needed card in the receiver's newest slot, so they don't take it.
        r.selfBridge &&
            selfNewest !== null &&
            sameId(state.cards[selfNewest], { suit: focus.suit, rank: ((state.stacks[focus.suit] ?? 0) + 1) }) &&
            isSelfBridgeable(state, focus, [me, t]);
        // A long chain the receiver's newest finishes: every earlier card sits where its holder will
        // play it (a clued card, an owed bridge, a newest card next to it), so nobody in between thinks
        // it's theirs (g4 move 7: green 1 P3's owed newest, 2 P1's clued, 3 P1's newest, 4 P0's own).
        const tailOk = !OFF.has('tailgive') && r.selfBridge && !selfOk && selfNewest !== null &&
            sameId(state.cards[selfNewest], { suit: focus.suit, rank: (focus.rank - 1) }) &&
            isTailSelfBridgeable(after, focus, me, t);
        if (r.selfBridge && !selfOk && !tailOk) {
            return {
                action: a,
                kind: 'bad-clue',
                score: -55,
                reason: distance > 1
                    ? `Nobody visibly holds the card it needs, so ${Array.from({ length: distance - 1 }, (_, i) => playerName((me + 1 + i) % n)).join(' and ')} would each think it might be their newest card and blind-play it before ${who} can.`
                    : `${who} would blind-play their newest card to start the bridge, but it isn't the card they need: a strike.`,
            };
        }
        const ownOk = !playable && isOwnBridgeable(state, focus, t, true);
        // The shapes the receiver can read (readClue's stepOf), checked against the real cards: a
        // chain that mixes other hands' cards with this clue's other cards (g3 move 1), or one
        // player's newest cards in order (g3 move 15).
        const chainOk = !playable && !selfOk && !ownOk && !OFF.has('gchain') && !isBridgeable(state, focus, [me, t]) &&
            (isChainBridgeable(after, focus, me, t, r.newlyTouched, a.clue.kind === 'suit', r.focus, true) ||
                ((a.clue.kind === 'suit' || !OFF.has('rlay')) && isLayeredBridgeable(after, focus, [me, t])));
        if (playable || selfOk || tailOk || ownOk || chainOk || isBridgeable(state, focus, [me, t])) {
            let score = 60;
            const why = [];
            // Not sure at once, but once the players before them pass without bridging they know: play
            // it forward to their turn and see (g4 turn 22: red to P1 for the red 1).
            let knowsByTurn = false;
            if (playable && !readsAsDirectPlay && distance > 1 && LOOKAHEAD_DEPTH === 0 && !OFF.has('bysim')) {
                LOOKAHEAD_DEPTH++;
                const prevV = VIEWER, prevC = COMMITTED;
                try {
                    let sim = after;
                    while (sim.status === 'ongoing' && sim.currentPlayer !== t)
                        sim = applyAction(sim, recommend(sim)[0].action);
                    if (sim.status === 'ongoing' && sim.strikes === after.strikes && sim.hands[t].includes(r.focus)) {
                        const top = recommend(sim)[0];
                        knowsByTurn = top !== undefined && top.action.type === 'play' && top.action.cardOrder === r.focus;
                    }
                }
                finally {
                    LOOKAHEAD_DEPTH--;
                    VIEWER = prevV;
                    COMMITTED = prevC;
                }
            }
            if (playable && (readsAsDirectPlay || knowsByTurn)) {
                score += knowsByTurn ? 6 : 10;
                why.push(knowsByTurn ? 'once the players before them pass without bridging, they know it plays' : 'they can play it right away');
            }
            else if (playable) {
                score -= 15;
                why.push("they can't tell it's playable yet, so they may wait for a bridge");
            }
            else if (ownOk) {
                why.push(`they play their own clued ${cardName({ suit: focus.suit, rank: ((state.stacks[focus.suit] ?? 0) + 1) })} first, then this`);
            }
            else {
                // A chain: every missing card that comes out as a blind play is an extra play this clue sets up.
                const top = state.stacks[focus.suit] ?? 0;
                let blind = selfOk ? 1 : 0;
                for (let rk = top + (selfOk ? 2 : 1); rk < focus.rank; rk++) {
                    const id = { suit: focus.suit, rank: rk };
                    const viaClued = state.hands.some((h, q) => q !== me && q !== t && h.some((o) => state.knowledge[o].clued && sameId(state.cards[o], id)));
                    // A card already due to be blind-played (an earlier clue called it) isn't a new play.
                    const called = !OFF.has('called') && state.hands.some((h, q) => q !== me && h.some((o) => COMMITTED.has(o) && sameId(state.cards[o], id)));
                    if (!viaClued && !called)
                        blind++;
                }
                // A self-bridge plays on the receiver's very next turn, like a direct play.
                score += 12 * blind + (selfOk ? 10 : blind > 0 ? 0 : -4);
                // Will the first blind bridge really come? Look from the holder's seat: if they wouldn't
                // see it as their duty, the receiver later guesses the other reading and strikes.
                const first = { suit: focus.suit, rank: (top + 1) };
                const holder = selfOk ? -1 : state.hands.findIndex((h, q) => q !== me && q !== t &&
                    h.some((o) => !state.knowledge[o].clued && sameId(state.cards[o], first)));
                if (holder >= 0 && LOOKAHEAD_DEPTH === 0 && !OFF.has('hold')) {
                    const prevV = VIEWER, prevC = COMMITTED;
                    let sees = false;
                    try {
                        const duty = bridgeDuty({ ...after, currentPlayer: holder }, analyzeGame(after, holder));
                        sees = duty !== null && sameId(after.cards[duty.cardOrder], first);
                    }
                    finally {
                        VIEWER = prevV;
                        COMMITTED = prevC;
                    }
                    if (!sees) {
                        return {
                            action: a,
                            kind: 'bad-clue',
                            score: -40,
                            reason: `${label} needs ${playerName(holder)} to blind-play the ${cardName(first)} first, but from their seat it doesn't look like their bridge: ${who} would end up guessing.`,
                        };
                    }
                }
                // A mixed or layered chain asks more of everyone (order of blind plays, which touched card
                // is which): play it forward, others moving as the bot would, until the receiver has had
                // two turns. A strike on the way means someone would misread it (4p rainbow seed 218: the
                // receiver took its newest green for the 2).
                if (chainOk && LOOKAHEAD_DEPTH === 0 && !OFF.has('csim')) {
                    LOOKAHEAD_DEPTH++;
                    const prevV = VIEWER, prevC = COMMITTED;
                    let strikes = false;
                    try {
                        let sim = after, turnsT = 0;
                        for (let k = 0; k < 2 * n && sim.status === 'ongoing' && turnsT < 2; k++) {
                            const p = sim.currentPlayer;
                            const next = applyAction(sim, recommend(sim)[0].action);
                            if (next.strikes > sim.strikes) {
                                strikes = true;
                                break;
                            }
                            if (p === t)
                                turnsT++;
                            sim = next;
                        }
                    }
                    finally {
                        LOOKAHEAD_DEPTH--;
                        VIEWER = prevV;
                        COMMITTED = prevC;
                    }
                    if (strikes) {
                        return { action: a, kind: 'bad-clue', score: -40,
                            reason: `${label} sets up a long chain, but played forward someone misreads it and strikes.` };
                    }
                }
                // A chain through this clue's own other card leaves the receiver unsure which touched card
                // is which: it takes one more clue to sort out (g3 move 2, 3 to P4). Count that cost.
                const sameTouchUsed = chainOk && !OFF.has('stcost') && r.newlyTouched.some((o) => o !== r.focus &&
                    state.cards[o].suit === focus.suit && state.cards[o].rank > top && state.cards[o].rank < focus.rank);
                if (sameTouchUsed)
                    score -= 13;
                const chain = `${focus.rank - top} plays from one clue`;
                why.push(selfOk
                    ? `nobody else can start the bridge, so they blind-play their newest card (the ${cardName(state.cards[selfNewest])}) first: ${chain}`
                    : tailOk
                        ? `every card up to the ${cardName(state.cards[selfNewest])} is where its holder will play it, and that last one is their own newest card: ${chain}`
                        : `someone must bridge the ${cardName({ suit: focus.suit, rank: (top + 1) })} first` + (blind > 0 ? `: ${chain}` : ''));
                if (sameTouchUsed)
                    why.push('but they will need one more clue to tell which touched card is which');
            }
            if (spread) {
                score += 6;
                why.push(`it's a second copy of ${playerName(holder)}'s clued ${focusName}, on purpose: they have another play first, so this spreads the plays and both get made before the game ends`);
            }
            const extra = r.newlyTouched.filter((o, i) => o !== r.focus && isPlayable(state, state.cards[o]) &&
                // A second copy of a card this clue already plays isn't another play.
                !r.newlyTouched.some((x, j) => (x === r.focus || j < i) && x !== o && sameId(state.cards[x], state.cards[o]))).length;
            const junk = r.newlyTouched.filter((o) => o !== r.focus && isTrash(state, state.cards[o])).length;
            // Other touched cards that will become playable (a bridge, or the receiver's own clued cards) are worth a little too.
            const later = r.newlyTouched.filter((o) => {
                if (o === r.focus)
                    return false;
                const c = state.cards[o];
                return !isPlayable(state, c) && !isTrash(state, c) &&
                    (isBridgeable(state, c, [me, t]) ||
                        // The receiver's earlier clued cards. Not this clue's own focus: after it plays, the
                        // other touched cards are only known to be higher, not which rank.
                        isOwnBridgeable(after, c, t, true, r.newlyTouched));
            }).length;
            // Two copies of the same card in one clue: after one plays, the other looks like a higher card.
            const dupes = r.newlyTouched.filter((o, i) => r.newlyTouched.some((x, j) => j < i && sameId(state.cards[x], state.cards[o])) ||
                r.touched.some((x) => !r.newlyTouched.includes(x) && sameId(state.cards[x], state.cards[o]))).length;
            // Other last copies touched on the way are protected for free (the chop is handled below).
            const tChopNow = chopOf(state, t);
            const savedToo = r.newlyTouched.filter((o) => o !== r.focus && o !== tChopNow && isCritical(state, state.cards[o]) && !isPlayable(state, state.cards[o]));
            // In the opening a 1 clue promises every 1 it touches, so each extra 1 is a full play.
            const promised = early && a.clue.kind === 'rank' && a.clue.rank === 1;
            // An already-clued card the re-touch makes known playable is a real extra play (g4, 4 to P1
            // also told P1 the red 4 was playable).
            const knownPlay = (s, o) => {
                const c = knowledgeCandidates(s, o, [t]);
                return c.length > 0 && c.every((x) => isPlayable(s, x.id));
            };
            const retouched = OFF.has('retouch') ? [] : r.touched.filter((o) => !r.newlyTouched.includes(o) &&
                isPlayable(state, state.cards[o]) && !knownPlay(state, o) && knownPlay(after, o) &&
                // Not if the conventions already told them it plays (a promised card).
                !cardCandidates(state, o, t, notes, [t]).every((x) => isPlayable(state, x.id)));
            // A duplicate whose extra copy still reads as a live card far from playable just sits
            // in hand: it costs a slot, and there is time to fix it. Cheaper than one misread soon.
            const softDupes = OFF.has('softdupe') ? 0 : r.newlyTouched.filter((o, i) => {
                const isDupe = r.newlyTouched.some((x, j) => j < i && sameId(state.cards[x], state.cards[o])) ||
                    r.touched.some((x) => !r.newlyTouched.includes(x) && sameId(state.cards[x], state.cards[o]));
                return isDupe && knowledgeCandidates(after, o, [t]).some((c) => !sameId(c.id, state.cards[o]) &&
                    !isTrash(state, c.id) && c.id.rank > (state.stacks[c.id.suit] ?? 0) + 2);
            }).length;
            score += (promised ? 12 : 3) * extra + 4 * later - 6 * junk - 8 * (dupes - softDupes) - 3 * softDupes + 4 * savedToo.length +
                10 * retouched.length;
            // A clue that pins the card exactly beats one that leaves its colour or number open: a 1 clue
            // on one card leaves them unsure which 1 it is if another copy turns up (Jordan, WR-S79M8Q).
            if (retouched.length > 0)
                why.push(`it also tells them the ${retouched.map((o) => cardName(state.cards[o])).join(' and ')} they already hold is playable now`);
            if (promised && extra > 0)
                why.push(`${extra + 1} plays from one clue: in the opening every 1 it touches gets played`);
            // The bridge is the next player's newest card: their blind play also keeps them off a
            // useful chop card, like a busy bluff. Only if they'd really make that blind play.
            {
                const seat = (me + 1) % n;
                const sc = seat === t ? null : chopOf(state, seat);
                const need = { suit: focus.suit, rank: ((state.stacks[focus.suit] ?? 0) + 1) };
                const mineNeed = state.hands[me].some((o) => state.knowledge[o].clued && knowledgeCandidates(state, o, [me]).some((c) => sameId(c.id, need)));
                if (sc !== null && !mineNeed && !isPlayable(state, focus) && !wontDiscard(seat) &&
                    (exposedChop(state, seat) || (isCritical(state, state.cards[sc]) && !isTrash(state, state.cards[sc])))) {
                    const prev = VIEWER, prevC = COMMITTED;
                    let bridges = false;
                    try {
                        const duty = bridgeDuty(after, analyzeGame(after, seat));
                        bridges = duty !== null && duty.cardOrder === newestUnclued(state, seat) && duty.waitingCard === r.focus;
                    }
                    finally {
                        VIEWER = prev;
                        COMMITTED = prevC;
                    }
                    if (bridges) {
                        score = Math.max(score + 20, 96);
                        why.push(`${playerName(seat)}'s blind play also keeps them from discarding the ${cardName(state.cards[sc])}`);
                    }
                }
            }
            if (savedToo.length > 0)
                why.push(`it also protects the ${savedToo.map((o) => cardName(state.cards[o])).join(' and ')}`);
            if (dupes > softDupes)
                why.push(`it touches two copies of the same card, so the extra copy will be misread later`);
            else if (dupes > 0)
                why.push(`it touches two copies of the same card; the extra one will sit in hand until someone fixes it`);
            if (later > 0)
                why.push(`it also sets up ${later === 1 ? 'another card' : `${later} more cards`} to play later`);
            if (junk > 0)
                why.push(`it also touches ${junk === 1 ? "a trash card" : `${junk} trash cards`}, which is noise`);
            if (distance === 1)
                score += 2;
            // Discard management: protect a useful chop card nobody else holds a copy of,
            // or keep the next player busy with a play so they don't discard it.
            const tChop = chopOf(state, t);
            const needNow = { suit: focus.suit, rank: ((state.stacks[focus.suit] ?? 0) + 1) };
            const finesseBefore = focus.rank === needNow.rank + 1 &&
                !state.hands[me].some((o) => state.knowledge[o].clued && knowledgeCandidates(state, o, [me]).some((c) => sameId(c.id, needNow))) &&
                Array.from({ length: distance - 1 }, (_, i) => (me + 1 + i) % n)
                    .some((q) => { const x = newestUnclued(state, q); return x !== null && sameId(state.cards[x], needNow); });
            // A play keeps them busy, so they won't discard a last copy on their chop this turn:
            // the save can wait, and this clue gets cards played as well.
            if (tChop !== null && !wontDiscard(t) &&
                // A likely play keeps them off their chop too: if they wait a round to rule out a
                // bridge from a later player, they give a clue meanwhile, then play. Or the bridge is
                // the newest card of someone between us, blind-played before their turn.
                ((distance === 1 && (readsAsDirectPlay || (playable && r.explanations.every((e) => e.kind === 'direct' || e.kind === 'bridge')))) ||
                    (!playable && finesseBefore)) &&
                !r.touched.includes(tChop) && isCritical(state, state.cards[tChop]) && !isTrash(state, state.cards[tChop])) {
                score = Math.max(score + 19, 94); // above an urgent save (93), keeping the play clue's own value
                why.push(readsAsDirectPlay || finesseBefore
                    ? `it keeps them busy playing, so the ${cardName(state.cards[tChop])} on their chop is safe for now`
                    : `it gives them a likely play (they may give a clue first while a bridge is ruled out), so they won't discard the ${cardName(state.cards[tChop])} on their chop`);
            }
            // A last copy on the next player's chop, and they have nothing else to do: this clue is a
            // save as well as a play, and just as urgent. It comes before your own plays, which can wait.
            const urgentRescue = tChop !== null && r.focus === tChop && distance === 1 && !wontDiscard(t) &&
                isCritical(state, state.cards[tChop]) && !isTrash(state, state.cards[tChop]);
            if (urgentRescue)
                why.push(`it's the last copy and they'd discard it next: as urgent as a save`);
            if (tChop !== null && exposedChop(state, t)) {
                if (r.focus === tChop && distance === 1 && isPlayable(state, state.cards[tChop]) && !hasKnownPlay(t)) {
                    // They'd discard the only visible copy of a playable card next: clue it now. Letting it go
                    // tells them a copy is in their own hand.
                    score = Math.max(score, 88);
                    why.push(`otherwise they'd discard it next, and nobody else holds one`);
                }
                else if (r.touched.includes(tChop)) {
                    // Worth more when they have nothing to play: they'd be discarding it soon.
                    score += hasKnownPlay(t) ? 5 : 8;
                    why.push(`it also protects the ${cardName(state.cards[tChop])} on their chop`);
                }
                else if (distance === 1 && state.clueTokens <= 4 && (receiverWillPlay || selfOk)) {
                    score += 3;
                    why.push(`it gives them a play instead of discarding the ${cardName(state.cards[tChop])}`);
                }
                else if (!readsAsDirectPlay && !selfOk && !hasKnownPlay(t)) {
                    // They wait for the bridge with nothing to play, so the chop card goes meanwhile.
                    score -= 12;
                    why.push(`they'd wait for the bridge with nothing to play and discard the ${cardName(state.cards[tChop])} meanwhile`);
                }
            }
            // Someone sitting between you and the receiver can give this clue in time. One penalty,
            // whichever reason is stronger:
            //  - the next player has nothing to do and would discard a useful card nobody else holds,
            //    so you discard and leave the clue to them (it can't beat your own discard);
            //  - otherwise, if it isn't urgent and you have a play, you play and leave it to them.
            const between = Array.from({ length: distance - 1 }, (_, i) => (me + 1 + i) % n);
            // Anyone between you and the receiver who'd otherwise be idle with a useful chop card can
            // give this clue on their turn instead of discarding.
            const q = between.find((x) => exposedChop(state, x) && !hasKnownPlay(x)) ?? (me + 1) % n;
            const urgent = r.focus === chopOf(state, t) || isCritical(state, focus);
            if (distance >= 2 && state.clueTokens < state.config.maxClueTokens && exposedChop(state, q) && !hasKnownPlay(q)) {
                const myDiscard = 25 + 5 * (state.config.maxClueTokens - state.clueTokens);
                score = Math.min(score, myDiscard - 5);
                why.push(`but this leaves ${playerName(q)} idle: they'd have nothing better than discarding the ` +
                    `${cardName(state.cards[chopOf(state, q)])}, and they can give this clue before ${who}'s turn. Leave it to them`);
            }
            else if (!urgent && between.length > 0 && myKnownPlay && state.clueTokens > 2) {
                // (Low on clues, give it yourself: they discard for a clue instead of spending one, and
                // your play waits for a turn when you'd otherwise have to discard.)
                score -= 12;
                why.push(`${between.map(playerName).join(' or ')} can give this clue before ${who}'s turn, and you have a play`);
            }
            // A tie between cards everyone knows the same about is certain: newest wins. Other near-ties
            // are risky, since the giver can't see their own hand and the receiver can.
            const sameKnowledge = (o) => {
                const k = after.knowledge[o], kf = after.knowledge[r.focus];
                return k.possibleSuits.join() === kf.possibleSuits.join() && k.possibleRanks.join() === kf.possibleRanks.join();
            };
            const certainTie = r.focusMargin <= 1e-9 && r.newlyTouched.every(sameKnowledge);
            // When the newest touched card wins, the reading is safe: it's what rule 2 expects, and
            // ties go to the newest anyway. Only an older card edging out the newest is a close call.
            const newestWins = r.focus === r.newlyTouched[0];
            if (r.focusMargin < 0.1 && !certainTie && !newestWins) {
                score -= 15;
                why.push('but the focus is a close call and could be misread');
            }
            // A blind play promised before their turn (a finesse on their card) keeps them busy too.
            const busyT = hasKnownPlay(t) || Array.from({ length: distance - 1 }, (_, i) => (me + 1 + i) % n)
                .some((q) => state.hands[q].some((x) => COMMITTED.has(x)));
            if (r.focus === chopOf(state, t) && isCritical(state, focus)) {
                // Only a save if the chop was in danger: not when they're busy, or have known trash to
                // throw first (g3 move 52: P4's dead red 4 goes before the rainbow 4).
                const tTrash = !OFF.has('chopsafe') && state.hands[t].some((x) => {
                    if (x === r.focus)
                        return false;
                    const k = cardCandidates(state, x, t, notes, [t, me]);
                    return k.length > 0 && k.every((c) => isTrash(state, c.id));
                });
                const safe = busyT || tTrash;
                score += safe ? 0 : 10;
                why.push(safe ? "it's on their chop, so it's protected too" : 'it also saves a critical chop card');
            }
            // Urgent: above your own plays and an ordinary save, keeping this clue's own value as the tie-break.
            if (urgentRescue)
                score = 93 + score / 100;
            return { action: a, kind: 'play-clue', score, reason: `${label} gets the ${focusName}: ${why.join('; ')}.` };
        }
        return {
            action: a,
            kind: 'bad-clue',
            score: -25,
            reason: `${label} focuses the ${focusName}, which is neither playable nor reachable by a bridge.`,
        };
    };
    const moves = legalActions(state).map((a) => {
        const m = scoreAction(a);
        return { ...m, rules: RULES_FOR[m.kind] };
    });
    // A clue that fits nothing is only harmless if nobody can explain it with their own hidden
    // cards. Perfect logicians assume every clue means something, so a player who can't see
    // their hand might read it as asking them for a blind play. Prefer the clue nobody can read.
    for (const m of moves) {
        if (m.kind !== 'bad-clue' || m.score !== -25 || m.action.type !== 'clue')
            continue;
        const a = m.action;
        const after = applyAction(state, a);
        const misread = state.hands.some((_, x) => x !== me && x !== a.target && !readClue(state, after, a.target, a.clue, [x]).unclear);
        if (misread) {
            m.score = -45;
            m.reason += ' Worse, someone who can’t see their own cards could read it as asking them for a blind play.';
        }
    }
    // A known 5 finishes its suit and wins a clue back: play it before other known plays.
    if (state.clueTokens <= 1) {
        for (const m of moves) {
            if (m.kind === 'play' && m.action.type === 'play' && mine.get(m.action.cardOrder).cands.every((c) => c.id.rank === 5)) {
                m.score += 2;
                m.reason += ' It finishes the suit, which wins a clue back.';
            }
        }
    }
    // No clues left and the next player has nothing to play: they'll have to discard their chop.
    // If that's a last copy, discarding now gives them a clue to spend instead.
    if (state.clueTokens === 0) {
        const np = (me + 1) % n;
        const nc = chopOf(state, np);
        // Playing a known 5 finishes its suit and wins a clue back too: that's better still.
        const five = moves.find((m) => m.kind === 'play' && m.action.type === 'play' &&
            mine.get(m.action.cardOrder).cands.every((c) => c.id.rank === 5));
        if (five && nc !== null && !hasKnownPlay(np) && isCritical(state, state.cards[nc])) {
            five.score = Math.max(five.score, 86);
            five.reason += ` It finishes the suit, which wins a clue back for ${playerName(np)}, who would otherwise have to discard the ${cardName(state.cards[nc])}.`;
        }
        else if (nc !== null && !hasKnownPlay(np) && !playsUnlessIBridge(np) && isCritical(state, state.cards[nc]) && !isTrash(state, state.cards[nc])) {
            for (const m of moves) {
                // A scream already weighs this (it tells them to keep their chop) and a discard that
                // would scream by accident is graded on its own.
                if (m.action.type !== 'discard' || m.kind === 'bad-discard' || m.kind === 'scream' || m.score < 0)
                    continue;
                // Weigh what each discard could cost: losing a last copy loses it and every card above it
                // in its suit. Only trade if my discard is expected to cost less than theirs would.
                const lossOf = (c) => (isCritical(state, c) && !isTrash(state, c) ? 6 - c.rank : 0);
                if (m.kind !== 'discard-trash') {
                    const c = cardCandidates(state, m.action.cardOrder, me, notes, [me]);
                    const tot = c.reduce((x, y) => x + y.weight, 0);
                    const exp = tot === 0 ? Infinity : c.reduce((x, y) => x + y.weight * lossOf(y.id), 0) / tot;
                    if (exp >= lossOf(state.cards[nc]) - 0.5)
                        continue;
                }
                // Only if they'd spend that clue rather than discard anyway (they can't see their chop).
                if (LOOKAHEAD_DEPTH > 0)
                    continue;
                LOOKAHEAD_DEPTH++;
                const prevV = VIEWER, prevC = COMMITTED;
                let usesClue = false;
                try {
                    const top = recommend(applyAction(state, m.action))[0];
                    usesClue = top !== undefined && (top.action.type === 'clue' || top.action.type === 'play');
                }
                finally {
                    LOOKAHEAD_DEPTH--;
                    VIEWER = prevV;
                    COMMITTED = prevC;
                }
                if (!usesClue)
                    continue;
                // Known trash first: it gives the same clue back for nothing (seed 5001 move 41).
                m.score = Math.max(m.score, m.kind === 'discard-trash' && !OFF.has('trashfirst') ? 86 : 85);
                m.reason += ` With no clues, ${playerName(np)} would otherwise have to discard the ${cardName(state.cards[nc])} on their chop, the last copy; this gives them a clue to use instead.`;
            }
        }
    }
    // The last clue token: only the next player can bluff the player after them. If that
    // player's newest card is playable and nothing promises it, keep the token for that bluff.
    if (state.clueTokens === 1) {
        const r1 = (a, o) => a.type === 'clue' && applyAction(state, a).history.at(-1).type === 'clue' &&
            applyAction(state, a).history.at(-1).touched.includes(o);
        // The bluffer is the player right before the bluffed seat. Players in between me and the
        // bluffer must have plays of their own, so they won't spend the clue first.
        let nx = (me + 1) % n, after2 = (me + 2) % n;
        for (let k = 2; k < n; k++) {
            const x = (me + k) % n, b = (me + k - 1) % n;
            const between = Array.from({ length: k - 2 }, (_, i) => (me + 1 + i) % n);
            const nw = newestUnclued(state, x);
            if (nw !== null && isPlayable(state, state.cards[nw]) && !COMMITTED.has(nw) && between.every((q) => hasKnownPlay(q))) {
                nx = b;
                after2 = x;
                break;
            }
        }
        const o = after2 === me ? null : newestUnclued(state, after2);
        const c = o === null ? null : state.cards[o];
        const bluffable = c !== null && o !== null && isPlayable(state, c) && !COMMITTED.has(o) &&
            !state.hands.some((h) => h.some((x) => state.knowledge[x].clued && sameId(state.cards[x], c)));
        if (bluffable && n >= 4) {
            for (const m of moves) {
                if (m.action.type !== 'clue' || (m.kind !== 'play-clue' && m.kind !== 'fill-in-clue'))
                    continue;
                if (m.score >= 85)
                    continue; // urgent
                const direct = m.action.target === after2 && m.action.type === 'clue' && r1(m.action, o);
                // Cluing it yourself spends the token the bluff would have used for a two-for-one.
                m.score -= direct ? 20 : 12;
                m.reason += direct
                    ? ` But ${playerName(nx)} can bluff it out instead, which also tells someone else something; discard to give them the clue.`
                    : ` It spends the last clue, and ${playerName(nx)} is the only one who can bluff out ${playerName(after2)}'s ${cardName(c)}.`;
            }
        }
    }
    // A play clue that keeps the receiver busy makes saving them unnecessary this turn, however
    // many extra cards the save would protect: rank it just above any save to that player.
    for (const busy of moves) {
        if (busy.kind !== 'play-clue' || busy.action.type !== 'clue' || !/keeps them busy playing/.test(busy.reason))
            continue;
        const t = busy.action.target;
        const best = Math.max(-Infinity, ...moves.filter((m) => m.kind === 'save' && m.action.type === 'clue' && m.action.target === t).map((m) => m.score));
        if (best >= busy.score)
            busy.score = best + 1;
    }
    // The next player has nothing to play and a useful card nobody else holds on their chop:
    // a clue that gives them a play right away keeps it safe, and my own clued play can wait.
    {
        const np = (me + 1) % n;
        const myPlay = moves.filter((m) => m.kind === 'play').reduce((x, m) => Math.max(x, m.score), -Infinity);
        if (n >= 3 && state.clueTokens >= 5 && myPlay > 0 && exposedChop(state, np) && !hasKnownPlay(np)) {
            for (const m of moves) {
                if (m.kind !== 'play-clue' || m.action.type !== 'clue' || m.action.target !== np || !m.reason.includes('play it right away'))
                    continue;
                // Not if it's a copy of my own known play.
                const got = /gets the (\w+) (\d)/.exec(m.reason);
                if (got && moves.some((pm) => pm.kind === 'play' && pm.action.type === 'play' &&
                    mine.get(pm.action.cardOrder).cands.every((c) => c.id.suit === got[1] && c.id.rank === +got[2])))
                    continue;
                if (m.score <= myPlay) {
                    m.score = myPlay + 1;
                    m.reason += ` It keeps them busy, so they won't discard the ${cardName(state.cards[chopOf(state, np)])} on their chop; your own play can wait.`;
                }
            }
        }
    }
    // Playing a known 5 gives a clue back: if the next player would then have 3 or more clues,
    // they'll spend one rather than discard their chop, so keeping them busy isn't urgent
    // (g2 move 23: playing the yellow 5 beat a "busy" bluff that kept the rainbow 3 safe).
    {
        const np = (me + 1) % n;
        const my5 = moves.filter((m) => m.kind === 'play' && m.action.type === 'play' &&
            mine.get(m.action.cardOrder).cands.every((c) => c.id.rank === 5)).reduce((x, m) => Math.max(x, m.score), -Infinity);
        if (my5 > 0 && state.clueTokens + 1 >= 3) {
            for (const m of moves) {
                if (m.action.type !== 'clue' || m.score <= my5)
                    continue;
                const keepsNpBusy = (m.kind === 'bluff-clue' && m.reason.includes(`keeps ${playerName(np)} from discarding`)) ||
                    (m.kind === 'play-clue' && m.action.target === np && /keeps them busy/.test(m.reason));
                if (keepsNpBusy)
                    m.score = my5 - 1;
            }
        }
    }
    // A trash clue protects a chop card for later. If another move gets the card just below it
    // played now, the chop card is about to be playable and will be clued or played soon anyway:
    // that move is worth more than the protection.
    for (const tm of moves) {
        if (tm.kind !== "trash-clue" || tm.action.type !== "clue")
            continue;
        const c = chopOf(state, tm.action.target);
        if (c === null)
            continue;
        const below = { suit: state.cards[c].suit, rank: state.cards[c].rank - 1 };
        if (below.rank < 1 || (state.stacks[below.suit] ?? 0) !== below.rank - 1)
            continue;
        const name = `${below.suit} ${below.rank}`;
        const opener = moves.find((m) => m !== tm && m.score > 0 && ((m.kind === 'play' && m.action.type === 'play' && mine.get(m.action.cardOrder).cands.every((x) => sameId(x.id, below))) ||
            (m.kind === 'play-clue' && m.reason.includes(`gets the ${name}`))));
        if (opener) {
            tm.score = Math.min(tm.score, opener.score - 1);
            tm.reason += ` But ${opener.kind === 'play' ? 'playing your' : 'a clue that gets the'} ${name} now makes that card playable soon anyway, which is worth more.`;
        }
    }
    // A fix: a teammate is sure a clued card is something it isn't, and would play it as that soon
    // (a strike). A clue that corrects the belief is worth it.
    for (let t = 0; t < n; t++) {
        if (t === me)
            continue;
        let ownNotes;
        const wrong = state.hands[t].filter((o) => {
            if (!state.knowledge[o].clued)
                return false;
            const c = cardCandidates(state, o, t, notes, [t, me]);
            if (c.length === 1 && CHAIN_FOCUS.has(o) && !sameId(c[0].id, state.cards[o]) && c[0].id.rank <= (state.stacks[c[0].id.suit] ?? 0) + 2 && !isTrash(state, c[0].id))
                return true;
            // Or they're sure it's a card one away, and it isn't: they'll play it as soon as the card
            // below lands (g4 turn 8: P3 reads its yellow 4 as the yellow 2, with the yellow 1 coming).
            // (My view of their read can keep an option open that only my own hidden cards allow: 4p
            // seed 297, P1 is sure its newest blue is the 2, I see "blue 2 or 5". Their seat decides.)
            const oneAway = (id) => !sameId(id, state.cards[o]) && id.rank === (state.stacks[id.suit] ?? 0) + 2 && !isTrash(state, id);
            const guess = c.length === 1 ? c[0] : (OFF.has('fixseat') ? undefined : c.find((x) => oneAway(x.id)));
            if (!OFF.has('fixnext') && guess && oneAway(guess.id) && !isPlayable(state, state.cards[o])) {
                // ...as they see it from their own seat, and with the card below it visibly coming.
                const below = { suit: guess.id.suit, rank: (guess.id.rank - 1) };
                const coming = state.hands.some((h, q) => q !== t && h.some((x) => state.knowledge[x].clued && sameId(state.cards[x], below)));
                const prevV = VIEWER, prevC = COMMITTED;
                try {
                    ownNotes ??= analyzeGame(state, t);
                    const own = cardCandidates(state, o, t, ownNotes, [t]);
                    if (coming && own.length === 1 && sameId(own[0].id, guess.id))
                        return true;
                }
                finally {
                    VIEWER = prevV;
                    COMMITTED = prevC;
                }
            }
            // Or they're sure it's playable and it isn't: most often a duplicate whose other copy was
            // just played (4p seed 204: P2's clued 1 is the purple 1 it clued in P3's hand).
            if (OFF.has('fixall') || isPlayable(state, state.cards[o]))
                return false;
            // Judge it from their own seat (their notes, not mine): my view of their read can keep
            // options open that they've ruled out (g3 move 1: after the green 1, P4 is sure its newest
            // green is the 2; it's the 3).
            const prevV = VIEWER, prevC = COMMITTED;
            try {
                ownNotes ??= analyzeGame(state, t);
                const own = cardCandidates(state, o, t, ownNotes, [t]);
                return own.length > 0 && own.every((x) => isPlayable(state, x.id));
            }
            finally {
                VIEWER = prevV;
                COMMITTED = prevC;
            }
        });
        if (wrong.length === 0)
            continue;
        // A delay is a free fix: they read their card as one above my clued card, so holding mine a
        // turn tells them it isn't (the delay message; g2 move 33: P2 holds its purple 2, so P0's
        // leading purple isn't the 3). Their misplay can't come before my card plays.
        if (!OFF.has('delayfix')) {
            const held = [];
            const covered = wrong.every((o) => {
                const c = cardCandidates(state, o, t, notes, [t, me]);
                const guess = c.find((x) => !sameId(x.id, state.cards[o]) && x.id.rank === (state.stacks[x.id.suit] ?? 0) + 2);
                if (!guess)
                    return false;
                const below = { suit: guess.id.suit, rank: (guess.id.rank - 1) };
                const x = state.hands[me].find((y) => state.knowledge[y].clued && state.knowledge[y].possibleSuits.length === 1 &&
                    mine.get(y).cands.length > 0 && mine.get(y).cands.every((k) => sameId(k.id, below)));
                if (x === undefined)
                    return false;
                held.push(x);
                return true;
            });
            // (Not another play: only a clue or a discard reads as holding it back.)
            const other = moves.filter((m) => m.action.type !== 'play' && !(m.action.type === 'clue' && m.action.target === t))
                .sort((a, b) => b.score - a.score)[0];
            // Only when it's cheap: someone can't fix in between, clues are short, or I have a useful
            // clue or save to give anyway (g2 move 33: P2's rainbow save). Otherwise I play, and the
            // next player fixes it with a clue.
            const between = Array.from({ length: (t - me + n) % n - 1 }, (_, k) => (me + 1 + k) % n);
            const cheap = OFF.has('delaycheap') || between.length === 0 || state.clueTokens <= 1 || (other !== undefined && other.action.type === 'clue' && other.score >= 50);
            if (covered && held.length > 0 && other && other.score >= 20 && cheap) {
                for (const m of moves)
                    if (m.action.type === 'play' && m.score >= other.score) {
                        m.score = other.score - 1;
                        m.reason += ` But hold it a turn: ${playerName(t)} reads their ${cardName(state.cards[wrong[0]])} as the next card after it, and your delay tells them it isn't.`;
                    }
                other.reason += ` (Holding your known play a turn also fixes ${playerName(t)}'s read for free.)`;
                continue;
            }
        }
        // Let a trash card bomb: the strike throws away nothing, and the clue is worth more when clues are
        // short and no strike has been spent yet (g2 move 40: P1's dead yellow 3, read as the green 3).
        if (!OFF.has('letbomb') && LOOKAHEAD_DEPTH === 0 && state.strikes === 0 && state.clueTokens <= 1 && state.drawPile.length > 2 * n &&
            wrong.every((o) => isTrash(state, state.cards[o]))) {
            const best = moves.filter((m) => !(m.action.type === 'clue' && m.action.target === t)).sort((a, b) => b.score - a.score)[0];
            if (best)
                best.reason += ` ${playerName(t)} will play their ${cardName(state.cards[wrong[0]])} as a different card and strike, but it's trash: with no strikes yet and clues short, that's cheaper than a fix clue.`;
            continue;
        }
        // No fix if they won't get to the misplay: play it forward without one. If their next turn goes
        // to something more urgent and the card is playable by the turn after, the clue is wasted (g2
        // move 48: P0 reads its green 5 as the purple 5, but must save P1's last green 3 first, and
        // green reaches 4 before P0 moves again).
        if (!OFF.has('fixbusy') && LOOKAHEAD_DEPTH === 0) {
            const tried = moves.filter((m) => m.score >= 40 && m.score < 95 && !(m.action.type === 'clue' && m.action.target === t))
                .sort((a, b) => b.score - a.score).slice(0, 4);
            const safe = tried.filter((m) => safeWithoutFix(state, m, t, wrong));
            if (safe.length > 0) {
                // The safe line wins over the ones that end in their misplay.
                const best = safe[0];
                for (const m of tried)
                    if (!safe.includes(m) && m.score >= best.score) {
                        m.score = best.score - 1;
                        m.reason += ` But then ${playerName(t)} plays their misread ${cardName(state.cards[wrong[0]])} too early.`;
                    }
                best.reason += ` ${playerName(t)} misreads their ${cardName(state.cards[wrong[0]])}, but they have something more urgent first, and the card is playable by the time they get back to it: no fix needed.`;
                continue;
            }
        }
        for (const m of moves) {
            // Not a clue the rules already reject: a fix that misleads someone else costs more than it saves.
            if (m.action.type !== 'clue' || m.action.target !== t || m.score >= 84 || m.kind === 'bad-clue' || m.score < 0)
                continue;
            const after = applyAction(state, m.action);
            const prevV = VIEWER, prevC = COMMITTED;
            let fixed;
            try {
                const ns = analyzeGame(after, t);
                fixed = wrong.find((o) => {
                    const c = cardCandidates(after, o, t, ns, [t]);
                    return !(c.length === 1 && !sameId(c[0].id, after.cards[o])) && !(c.length > 0 && c.every((x) => isPlayable(after, x.id)));
                });
            }
            finally {
                VIEWER = prevV;
                COMMITTED = prevC;
            }
            if (fixed !== undefined) {
                const prevV2 = VIEWER, prevC2 = COMMITTED;
                let was;
                try {
                    was = cardCandidates(state, fixed, t, ownNotes ?? analyzeGame(state, t), [t])[0].id;
                }
                finally {
                    VIEWER = prevV2;
                    COMMITTED = prevC2;
                }
                // Urgent only from the last seat before theirs: anyone in between sees it too and can fix it
                // with the clue I'd save (g1 table, move 46: P1 discards, P2 gives the fix).
                const between = (t - me + n) % n - 1;
                const later = !OFF.has('defer') && between === 1 && !CHAIN_FOCUS.has(fixed) && state.clueTokens >= 1;
                // A fix that also touches a duplicate leaves a card to clean up later: a cleaner fix wins ties.
                const dupe = m.kind === 'duplicate-clue';
                // A fix that also gets something done beats a bare one (Jordan: a fix clue isn't worth it
                // unless it gets something else).
                const own = OFF.has('fixvalue') || m.kind === 'fill-in-clue' || dupe ? 0 : Math.min(10, Math.max(0, Math.round(m.score / 8)));
                m.score = (later ? Math.max(m.score, 54) : 84 + own) - (dupe ? 2 : 0);
                if (dupe || m.kind === 'fill-in-clue')
                    m.reason = dupe ? `${clueName(m.action.clue)} to ${playerName(t)} also touches a copy of a card they already hold clued.` : '';
                m.kind = 'play-clue';
                m.reason = (m.reason ? m.reason + ' ' : '') + `${m.reason ? 'It' : `${clueName(m.action.clue)} to ${playerName(t)}`} fixes ${playerName(t)}'s read of their ${cardName(state.cards[fixed])}: they think it's the ${cardName(was)} and would play it too early.` +
                    (later ? ` Someone before them can give the fix too, so it can wait if you have something better.` : '');
            }
        }
    }
    // A bridge I owe can't wait: if I take a turn without it, the waiting player reads their card as
    // the direct play and strikes (g4 playout turn 26: a trash clue instead of the red 1 for P3's red 2).
    if (!OFF.has('bridgefirst')) {
        const owed = moves.find((m) => m.kind === 'bridge' && m.score >= 95);
        if (owed)
            for (const m of moves)
                if (m !== owed && m.score >= owed.score)
                    m.score = owed.score - 1;
    }
    // Two seats on, a last copy is about to go and nobody holds a clue: give the player in between
    // one to save it with. Throw away a card I know isn't needed (known trash, or a card I know
    // exactly whose other copy is in someone's hand) instead of playing (Jordan, 3p seed 5010 turn 21:
    // P2 discards its clued blue 4, P1 holds the other, and P0 clues blue to P1: blue 4 plus the blue 5).
    // Three players only: with more, the extra seats find other ways, and benchmarks drop in 5p rainbow.
    if (!OFF.has('savechain') && LOOKAHEAD_DEPTH === 0 && state.clueTokens === 0 && n === 3) {
        const nn = (me + 2) % n;
        const c = chopOf(state, nn);
        if (c !== null && isCritical(state, state.cards[c]) && !isTrash(state, state.cards[c]) &&
            !chopIsProtected(state, nn) && !screamedChop(state, nn) && !hasKnownPlay(nn)) {
            for (const m of moves) {
                if (m.action.type !== 'discard')
                    continue;
                const info = mine.get(m.action.cardOrder);
                const exact = info.cands.length === 1 ? info.cands[0].id : null;
                const spare = info.allTrash || (exact !== null && !isCritical(state, exact) &&
                    state.hands.some((h, q) => q !== me && h.some((x) => sameId(state.cards[x], exact))));
                if (!spare)
                    continue;
                m.score = Math.max(m.score, info.allTrash ? 89 : 88);
                m.reason += ` With no clues, nobody can save the ${cardName(state.cards[c])} on ${playerName(nn)}'s chop: this gives ${playerName((me + 1) % n)} the clue to do it` +
                    (info.allTrash ? '.' : `, and the other ${cardName(exact)} is still in play.`);
            }
        }
    }
    // Now-or-never first: the next player is about to discard a playable card only I can warn them
    // about. A play clue to someone further on can wait: the players in between see it too and can
    // give it, while you can't see your own hand to know they'll have anything else to do
    // (Jordan, 4p seed 402 turn 1: blue to P1 before 1 to P3).
    if (!OFF.has('nowfirst') && LOOKAHEAD_DEPTH === 0) {
        moves.sort((x, y) => y.score - x.score);
        const top = moves[0];
        const nx = (me + 1) % n;
        if (top && top.action.type === 'clue' && top.action.target !== nx && top.kind === 'play-clue' && top.score < 93) {
            const now = moves.find((x) => x.action.type === 'clue' && x.action.target === nx && /otherwise they'd discard it next/.test(x.reason) && x.score >= top.score - 10);
            if (now) {
                now.score = top.score + 1;
                now.reason += ` ${clueName(top.action.clue)} to ${playerName(top.action.target)} can wait: the players before them see it too.`;
            }
        }
        // Same idea with a useful (not last-copy) card on their chop when they have nothing to play:
        // with clues to spare they'd still throw it, and only I can stop that, while the clue further
        // on keeps (Jordan, 3p seed 5037 turn 1: yellow to P1, playing the yellow 1 and keeping the
        // yellow 2, before 1 to P2).
        const c = chopOf(state, nx);
        // They won't throw it if they have a useful clue of their own to give: an unclued playable card
        // in a hand they can see (Jordan, WR-S79M8Q turn 1: P1 has P3's green 1 to clue).
        // (Only when that chop card is itself playable: it'll get its own play clue soon. A useful card
        // that isn't playable yet, like seed 5037's yellow 2, still needs keeping now.)
        const c0 = chopOf(state, nx);
        const nxBusy = !OFF.has('nxbusy') && c0 !== null && isPlayable(state, state.cards[c0]) && state.clueTokens >= 2 && state.hands.some((h, q) => q !== me && q !== nx &&
            h.some((x) => !state.knowledge[x].clued && isPlayable(state, state.cards[x])));
        if (!OFF.has('nowchop') && !nxBusy && top && top.action.type === 'clue' && top.action.target !== nx && top.kind === 'play-clue' && !/\bfix/.test(top.reason) &&
            top.score <= 95 && state.clueTokens >= 5 && c !== null && !isTrash(state, state.cards[c]) && !hasKnownPlay(nx) &&
            !chopIsProtected(state, nx) && !state.hands.some((h, q) => q !== nx && h.some((x) => state.knowledge[x].clued && sameId(state.cards[x], state.cards[c])))) {
            const now = moves.find((x) => x.action.type === 'clue' && x.action.target === nx && x.kind === 'play-clue' &&
                x.score >= top.score - 15 && clueTouches(state, nx, x.action.clue).includes(c));
            if (now) {
                now.score = top.score + 1;
                now.reason += ` It keeps the ${cardName(state.cards[c])} off their chop, which only I can do now; ${clueName(top.action.clue)} to ${playerName(top.action.target)} can wait: the players before them see it too.`;
            }
        }
    }
    // Tie between a colour and a number clue to the same player on the same cards: the colour, which
    // tells them which card it is (Jordan, WR-S79M8Q: a 1 clue leaves them unsure which 1).
    if (!OFF.has('exact')) {
        for (const m of moves) {
            if (m.action.type !== 'clue' || m.action.clue.kind !== 'rank')
                continue;
            const a = m.action, mine2 = clueTouches(state, a.target, a.clue).join(',');
            const twin = moves.find((x) => x.action.type === 'clue' && x.action.target === a.target && x.action.clue.kind === 'suit' &&
                x.score === m.score && clueTouches(state, a.target, x.action.clue).join(',') === mine2);
            if (twin)
                m.score -= 0.5;
        }
    }
    // Play the next turn forward: if my move leaves the next player making a misplay I can see,
    // the best move that doesn't wins (3p seed 5010 turn 22: 5 to P1 saves the blue 5 but P1 then
    // blind-plays its newest card for the gentleman's discard; blue to P1 saves it and shows the blue 4).
    if (!OFF.has('nextstrike') && LOOKAHEAD_DEPTH === 0 && n >= 3 && state.drawPile.length > 0) {
        moves.sort((x, y) => y.score - x.score);
        const nx = (me + 1) % n;
        const strikes = (m) => {
            LOOKAHEAD_DEPTH++;
            const prevV = VIEWER, prevC = COMMITTED;
            try {
                const after = applyAction(state, m.action);
                if (after.status !== 'ongoing' || after.currentPlayer !== nx)
                    return false;
                const r = recommend(after)[0];
                // A blind play only: a clued misread is the fix rules' job, and changing my move just moves
                // it to another turn (5p rainbow seed 336).
                return !!r && r.action.type === 'play' && !isPlayable(after, after.cards[r.action.cardOrder]) && !after.knowledge[r.action.cardOrder].clued;
            }
            finally {
                LOOKAHEAD_DEPTH--;
                VIEWER = prevV;
                COMMITTED = prevC;
            }
        };
        const top = moves[0];
        if (top && top.action.type !== 'play' && strikes(top)) {
            const alt = moves.slice(1, 8).find((x) => x.score > 40 && x.score >= top.score - 30 && x.action.type !== 'play' && !strikes(x));
            if (alt) {
                alt.score = top.score + 1;
                alt.reason += ` ${top.action.type === 'clue' ? `${clueName(top.action.clue)} to ${playerName(top.action.target)}` : 'The other move'} would leave ${playerName(nx)} misplaying next turn.`;
            }
        }
    }
    // Spending the last clue: play the next turn forward. If the next player is then left with
    // nothing better than throwing away a last copy, a save beats the clue I was going to give
    // (benchmarks: most lost last copies go this way, e.g. standard 3p seed 5015 move 17).
    // Not only the last clue: with clues to spare, my move can still take away what keeps them off
    // their chop (3p seed 5021 turn 19: yellow to P2 uses the bluff P1 would have given instead).
    // Any unclued last copy in their hand counts, not just today's chop: my clue can move the chop
    // onto it (3p seed 5037 turn 4: purple to P1 moves the chop onto the red 5, thrown next turn).
    const nxP = (me + 1) % n;
    const nxAtRisk = !OFF.has('anyclue') && state.clueTokens >= 1 && !screamedChop(state, nxP) &&
        state.hands[nxP].some((o) => !state.knowledge[o].clued && isCritical(state, state.cards[o]) && !isTrash(state, state.cards[o])) &&
        (OFF.has('anycrit') ? (() => { const c = chopOf(state, nxP); return c !== null && isCritical(state, state.cards[c]) && !chopIsProtected(state, nxP); })() : true);
    if (!OFF.has('lastcheck') && LOOKAHEAD_DEPTH === 0 && (state.clueTokens === 1 || nxAtRisk)) {
        const nx = (me + 1) % n;
        moves.sort((x, y) => y.score - x.score);
        const loses = (m) => {
            LOOKAHEAD_DEPTH++;
            const prevV = VIEWER, prevC = COMMITTED;
            try {
                const after = applyAction(state, m.action);
                if (after.status !== 'ongoing')
                    return null;
                const r = recommend(after)[0];
                if (!r || r.action.type !== 'discard')
                    return null;
                const card = after.cards[r.action.cardOrder];
                return isCritical(after, card) && !isTrash(after, card) ? r.action.cardOrder : null;
            }
            finally {
                LOOKAHEAD_DEPTH--;
                VIEWER = prevV;
                COMMITTED = prevC;
            }
        };
        for (let i = 0; i < Math.min(3, moves.length); i++) {
            const m = moves[i];
            if (m.action.type !== 'clue' || m.kind === 'save')
                break;
            const lost = loses(m);
            if (lost === null)
                break;
            // The best move that doesn't leave them that discard: a save, or a clue that also covers it
            // (seed 5001 move 40: the purple clue plays the purple 5 off their chop).
            // A save for them first (whatever its score: it was only low because it looked like it could wait).
            const touchesLost = (x) => x.action.type === 'clue' && x.action.target === nx &&
                clueTouches(state, nx, x.action.clue).includes(lost);
            const save = moves.find((x) => x.kind === 'save' && x.action.type === 'clue' && x.action.target === nx && loses(x) === null) ??
                // Or any clue that touches the card they'd lose (seed 5037 turn 4: 5 to P1, read as a stall, marks the red 5).
                (OFF.has('touchlost') ? undefined : moves.find((x) => x.kind !== 'bad-clue' && touchesLost(x) && loses(x) === null)) ??
                moves.slice(i + 1, i + 6).find((x) => x.score > 40 && loses(x) === null);
            if (!save)
                break;
            if (save.score <= m.score)
                save.score = m.score + 1;
            save.reason += ` ${m.action.type === 'clue' ? `${state.clueTokens === 1 ? "It's the last clue: " : 'Played forward, '}${clueName(m.action.clue)} to ${playerName(m.action.target)} instead` : 'The alternative'} leaves ${playerName(nx)} nothing better than discarding the ${cardName(state.cards[lost])}.`;
            break;
        }
    }
    return moves.sort((x, y) => y.score - x.score);
}
/** Grades a move against the convention ranking (for the puzzle trainer). */
export function gradeAction(state, action) {
    const ranking = recommend(state);
    const chosen = ranking.find((m) => actionKey(m.action) === actionKey(action));
    if (!chosen)
        throw new Error(`illegal action: ${actionKey(action)}`);
    const best = ranking[0];
    const gap = best.score - chosen.score;
    const verdict = gap <= 3 ? 'best' : chosen.score > 0 && gap <= 15 ? 'good' : chosen.score >= 0 ? 'weak' : 'mistake';
    return { verdict, chosen, best, ranking };
}
