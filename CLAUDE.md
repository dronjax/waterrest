# WaterRest — notes for Claude

Hanabi convention trainer: a TypeScript engine, a convention bot, and puzzles (from Jordan's
table games and from bot self-play) served as a web app on GitHub Pages.

## Layout
- `src/engine.ts` game rules; `src/conventions.ts` the bot (`recommend(state)` ranks every move,
  best first, with a kind, score and plain-language reason); `src/puzzles.ts` puzzle generation.
- `games/g1..g4.json` Jordan's table games (moves with his notes). The bot should agree with them.
- `samples/*.json` puzzle sets merged into the app (`samples/generated` is ignored).
  `puzzles-bot-*.json` are bot self-play (rainbow, 3–5 players).
- `app-src/shell.html` + `app/app.js` the web app; `app/sw.js` holds the cache version (bump it
  when app files change).
- `archive/why.json` cached per-move reasons per deal (`node scripts/add-why.ts`).

## Commands
- Build the app: `set -o pipefail; node scripts/build-app.ts` (compiles, merges samples, writes
  app/puzzles.json, archive.json, why.json, index.html).
- Tests: `timeout 280 node --test test/*.test.ts`.
- Agreement with a table game: `node scripts/agreement.ts g3 -v` (moves are 1-based:
  action index = move − 1).
- Show a stretch of a game step by step: `node scripts/sequence.ts --game g2 --from 40 --to 56 ...`
  (see the waterrest-sequence-review skill).
- Generate puzzles: `node scripts/generate-puzzles.ts --count 30 --players 3,4,5 --rainbow --seed 3000 --out samples/puzzles-bot-N.json`.
  Use a new seed range each time; existing puzzle codes (and players' progress) must not change.
- Deploy: commit, `git push origin main`; the Pages workflow publishes `app/`
  (`gh run list --workflow pages.yml`).

## How bot changes are made
- Every new rule sits behind a flag: `if (!OFF.has('name'))`, switched off with `WR_OFF=name`, so it
  can be benchmarked on and off. Add a test in `test/conventions.test.ts` for each rule.
- Benchmark self-play before keeping a change: average score per config (s3, s4 = standard 3/4
  players, max 25; r4, r5 = rainbow, max 30), 100 seeds each. Differences under ~0.3 are noise:
  confirm on a second seed range before trusting them.
- Judge a teammate's reading from their seat, never with cards they can't see (the giver can't
  see their own hand either).
- If a table move relied on information the giver couldn't see, it's a style or lucky difference,
  not a rule to teach.

## Current state (Dec 2026)
- Standard variant is the weak spot: ~22.5/25 average, few perfect games. Most lost points are
  last copies thrown off the chop while clues are at 0–1, then running out of turns (4p).
- Root cause measured (standard 3p): the team sits at 0–1 clues on ~46% of turns; play clues get
  ~1.1 cards played each (75% get exactly one), blind plays add ~0.08 per clue. Reaching 25 needs
  roughly 1.3+ cards per clue. Tried and found neutral: last-clue save rules (kept: `lastcheck`),
  weighting extra touched cards higher (reverted: better multi-card clues rarely exist), finesse
  availability (the bot already takes most it sees).
- Next idea: review lost standard games move by move with Jordan to find conventions the bot lacks.
- g3 disagreements are parked (moves 3, 9, 12, 33, 40, 52, 53, 57).
- Puzzle answers must stay right under the current bot (test: "the current bot still finds every
  answer"); histories are kept as played.

## Good touch (tried, off)

Jordan's rule: assume a clued card isn't a duplicate unless something says so. It's behind `WR_ON=gtdup`.
Average score against the current bot:

- Reading alone, first version: about -0.4 a game (60 games per setup). It adds strikes from duplicates
  touched by an earlier clue and later read as "surely the other card".
- Penalising clues that touch a second copy, without the reading: no gain (-0.1 to -0.2).
- Reading plus both penalties (second copy 10, dead card 16): +0.15 on seeds 601+, -0.05 on seeds 2001+
  (100 games per setup), so even. Five-player rainbow lost 0.9 on the second set.
- The penalties break taught moves (g1 move 56, g4 turn 31, 3p seed 5010), where cluing the second copy
  is the point. The reading alone breaks no test but stops the bot finding WR-32AJT6 and WR-TGW93D.
