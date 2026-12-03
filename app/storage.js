// Where WaterRest keeps things. One interface, three back ends:
//   claude   - the page hosted on Claude: its database, signed in as the viewer
//   firebase - your own hosting with app/firebase-config.js filled in
//   local    - anywhere else: this browser only, no shared ratings or leaderboard
//
// Every back end has the same methods:
//   kind, shared, canSignIn, canRename, label()
//   loadProgress()            -> saved progress object or null
//   saveProgress(progress)
//   puzzleRatings()           -> Map(puzzleId -> {r, n}) learned from everyone's answers
//   recordPuzzle(id, delta, base) -> applies one rated attempt to a puzzle
//   savePlayer({rating, n, solved})
//   leaderboard()             -> [{id, name, rating, n, solved, me}]
//   sendReport(item)          -> 'cloud' or 'device'
//   signIn(), rename(name)    -> where supported

const clamp = (r) => Math.min(3500, Math.max(100, Math.round(r)));

function deviceReports(item) {
  let list = [];
  try { list = JSON.parse(localStorage.getItem('waterrest-reports') || '[]'); } catch {}
  list.push(item);
  try { localStorage.setItem('waterrest-reports', JSON.stringify(list.slice(-200))); } catch {}
  return list;
}

export function localBackend() {
  return {
    kind: 'local', shared: false, canSignIn: false, canRename: false,
    label: () => 'Saved in this browser only.',
    async loadProgress() { return null; },
    async saveProgress() {},
    async puzzleRatings() { return new Map(); },
    async recordPuzzle() {},
    async savePlayer() {},
    async leaderboard() { return []; },
    async sendReport(item) { deviceReports(item); return 'device'; },
  };
}

/** The Claude-hosted page: its db (per-viewer progress, shared ratings) and user (ids and names). */
async function claudeBackend() {
  const use = window.claude?.use;
  if (!use) return null;
  const [db, user] = await Promise.all([use('db'), use('user')]);
  if (!db || !user) return null;
  const uid = await user.id();
  if (!uid) return null;
  let writing = Promise.resolve();
  const serial = (fn) => (writing = writing.then(fn, fn)); // one write at a time

  return {
    kind: 'claude', shared: true, canSignIn: false, canRename: false,
    label: () => 'Synced to your Claude account. Ratings and the leaderboard are shared with everyone you share WaterRest with.',
    async loadProgress() {
      const snap = await db.doc(`data/users/${uid}/progress`).get();
      return snap.exists ? snap.data() : null;
    },
    saveProgress(p) { return serial(() => db.doc(`data/users/${uid}/progress`).set(JSON.parse(JSON.stringify(p)))); },
    async puzzleRatings() {
      const snap = await db.collection('puzzles').limit(1000).get();
      return new Map(snap.docs.map((d) => [d.id, d.data()]));
    },
    recordPuzzle(id, delta, base) {
      return serial(async () => {
        const ref = db.doc(`puzzles/${id}`);
        const snap = await ref.get();
        const cur = snap.exists ? snap.data() : { r: base, n: 0 };
        await ref.set({ r: clamp(cur.r + delta), n: (cur.n || 0) + 1 });
      });
    },
    savePlayer(p) { return serial(() => db.doc(`players/${uid}`).set({ rating: p.rating, n: p.n, solved: p.solved, badges: p.badges ?? 0, updated: Date.now() })); },
    async leaderboard() {
      const snap = await db.collection('players').orderBy('rating', 'desc').limit(25).get();
      const rows = snap.docs.map((d) => ({ id: d.id, ...d.data(), me: d.id === uid }));
      let names = {};
      try { names = await user.profiles(rows.map((r) => r.id)); } catch {}
      return rows.map((r) => ({ ...r, name: names[r.id]?.name || (r.me ? 'You' : 'Someone') }));
    },
    async sendReport(item) {
      deviceReports(item);
      try {
        await serial(async () => {
          const ref = db.doc(`reports/${uid}`);
          const snap = await ref.get();
          const items = snap.exists ? [...(snap.data().items || [])] : [];
          items.push(item);
          await ref.set({ items: items.slice(-200) });
        });
        return 'cloud';
      } catch { return 'device'; }
    },
  };
}

/** Picks the best back end this page can reach. Firebase loads only when configured. */
export async function connect() {
  try {
    const { default: config } = await import('./firebase-config.js');
    if (config && config.apiKey) {
      const { firebaseBackend } = await import('./firebase.js');
      const fb = await firebaseBackend(config);
      if (fb) return fb;
    }
  } catch { /* not configured, or Firebase unreachable */ }
  try {
    const cl = await claudeBackend();
    if (cl) return cl;
  } catch { /* not on Claude, or signed out */ }
  return localBackend();
}
