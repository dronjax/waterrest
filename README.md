# WaterRest

A Hanabi trainer built around one table's conventions. Puzzles come from real games played by a convention bot, so every answer can be checked against what actually happened.

The cards are sleeping water animals: each suit's colour is its clue colour, and the number of dozing animals (plus the corner numbers) is its rank. Rainbow is the jellyfish: a sixth colour with its own clue and one copy of each number. (The multicolor variant, where every colour touches rainbow, is also supported as `MULTICOLOR_VARIANT`.)

## What's in here

| Path | What it is |
| --- | --- |
| `src/engine.ts` | Rules engine: legal moves, clues, draws, final round, strikeouts, rainbow variant. Pure and immutable. |
| `src/analysis.ts` | Rule-level facts: trash, critical cards, max achievable score, pace. |
| `src/conventions.ts` | The table's conventions: chop, clue focus, play vs save, bridges, reverse (wait and see), bluffs. Scores every legal move with a reason. |
| `src/puzzles.ts` | Puzzle generator: plays bot games, keeps positions with one clearly best move, verifies it against the rest of the game, stores the continuation. |
| `src/view.ts` | What one player can see (hides your own cards). |
| `src/rating.ts` | Elo ratings for solvers and puzzles. |
| `app/storage.js` | Where data lives: Claude's page database, Firebase, or this browser only. |
| `app/firebase.js`, `firestore.rules`, `firebase.json` | The optional Firebase back end. Setup in [FIREBASE.md](FIREBASE.md). |
| `scripts/generate-puzzles.ts` | CLI for puzzle sets. |
| `scripts/build-app.ts` | Builds `app/`: compiles the engine for the browser, merges `samples/` into `app/puzzles.json`. |
| `app/` | The installable web app (no build step needed to serve it). |
| `samples/` | Generated puzzle sets. |

## The app

Five modes:

- **Puzzles:** browse by type. Every puzzle has a short code (like `WR-N9G8M`) shown above it; open one directly with `#WR-N9G8M` in the URL. *Report a problem* sends a note with the code, before or after answering.
- **Timeline:** scrub through the whole game from the deal to the puzzle position (your own cards stay hidden). After answering it continues into what happened next, so *Watch it play out* shows the answer paying off.
- **Learn:** eight lessons (chop, trash, known plays, play clues and focus, saves, bridges and waiting, bluffs, rainbow), each with the rule and three practice puzzles.
- **Daily 10:** a new set each day, weighted toward the categories you miss most, with a streak.
- **Play:** full games against convention bots, with hints and optional coaching on every move.
- **Progress:** your rating and its history, first-try accuracy by category, lessons done, streak, and the leaderboard.

### Ratings

Each first attempt at a puzzle is an Elo "game" between you and the puzzle. A best move wins, a playable move draws, anything else loses. You start at 1200. Puzzles start from their difficulty (900 to 1700) and, on a shared back end, learn from everyone's answers. Daily 10 picks puzzles near your rating.

### Badges

23 badges in four tiers (bronze, silver, gold, rainbow): rating milestones by peak (1300 to 1900), puzzles solved (1, 25, 100, all), a 10-in-a-row run, beating a puzzle rated 300+ above you, Daily streaks (3, 7, 28 days) and a perfect Daily 10, 80% first-try mastery in saves, play clues, bridges, bluffs and discards, finishing all lessons, and bot-game results (first game, a perfect 25, a perfect rainbow 30). Earned badges never expire; locked ones show progress. The leaderboard shows each player's badge count.

### Where data lives

| Hosted on | Progress | Puzzle ratings and leaderboard | Reports |
| --- | --- | --- | --- |
| Claude | Synced to your Claude account | Shared with everyone you share the page with | Readable by Claude |
| Your hosting + Firebase | Guest in the browser, synced after Google sign-in | Shared with all players | Firestore console |
| Your hosting, no Firebase | This browser only | Your rating only, no leaderboard | This browser only |

### Install on a phone

Deploying to GitHub Pages is automatic (`.github/workflows/pages.yml`) once Pages is set to *GitHub Actions* in the repo settings. Open the Pages URL on the phone, then:

- **iPhone:** Share → Add to Home Screen
- **Android:** menu → Install app

It works offline after the first visit.

## The conventions

1. **Discard** the oldest unclued card (the chop). No discarding at 8 clues.
2. **Play** newest first. In the opening (until anyone discards), every 1 a 1 clue touches is playable, and with several known 1s you play the one nearest the chop first, since it's the one you'd lose next. Once cards cycle, a 1 clue is like any other clue.
3. **Every clue is a play clue** unless it's a save.
4. **Save:** a number clue, or a rainbow clue on a rainbow card, that touches the chop and lands on a unique card. On a non-unique card it's still a play clue.
5. **Focus:** the newly touched card most likely to be playable (ties go to the newest). A number clue on the chop focuses the chop.
6. **Bridge:** if a play clue lands on a card that isn't playable yet, whoever holds the next missing card plays it, from a clued card or blind from the slot that was their newest when the clue was given. Each missing card comes from a different player.
7. **Reverse (wait and see):** if the receiver sees the bridge card in someone's newest slot, they wait. If that player has their turn and doesn't bridge, it was a direct play.
8. **Leave it to the next seat:** a play clue that isn't urgent can wait for a player between you and the receiver when you have a play of your own.
9. **Bluff:** only the player right after the clue giver can be bluffed. If their blind play plays but doesn't connect, the clued card is one away from playable.

Self-play with these conventions averages about 20 points across 2 to 4 players with no strikeouts.

## Develop

Node 22.18+ runs the TypeScript directly.

```
npm install
npm test                      # 50 tests: rules, conventions, puzzles, ratings, self-play
npm run typecheck
npm run puzzles -- --count 100 --out samples/puzzles-standard.json
npm run puzzles -- --count 30 --only bluff-clue,bridge --players 3,4,5 --out samples/puzzles-bluff-bridge.json
npm run puzzles -- --count 50 --rainbow --out samples/puzzles-rainbow.json
npm run build:app
npm run serve                 # http://localhost:8080
```


## Puzzle codes and the archive

Every puzzle has a code like `WR-KWG2JH`, made from the position itself: the deal plus
every move so far. The same position always gets the same code, even after the puzzles
are regenerated. `npm run build:app` adds every published position to
`archive/positions.json` (append-only, committed), and the app ships it as
`archive.json`. Opening a code that's no longer in the set rebuilds that exact position
from the archive and grades it by today's rules (it isn't rated).

Codes published before this change (five characters, like `WR-6SG5S`) were a hash of the
puzzle id; `scripts/backfill-archive.ts` added all of them from the git history, each
pointing at the most recent position it showed.
