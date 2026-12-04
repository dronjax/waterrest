// Firebase back end for self-hosted WaterRest (GitHub Pages, Firebase Hosting, anywhere).
// Loaded only when app/firebase-config.js has a config. See FIREBASE.md for setup.
//
// Firestore layout (rules in firestore.rules):
//   users/{uid}     private progress
//   players/{uid}   public leaderboard row: name, rating, n, solved
//   puzzles/{id}    shared puzzle rating: r, n
//   reports/{auto}  "this answer seems wrong" reports, readable in the Firebase console

const V = '10.12.2';
const CDN = `https://www.gstatic.com/firebasejs/${V}`;
const clamp = (r) => Math.min(3500, Math.max(100, Math.round(r)));

export async function firebaseBackend(config) {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`${CDN}/firebase-app.js`),
    import(`${CDN}/firebase-auth.js`),
    import(`${CDN}/firebase-firestore.js`),
  ]);
  const app = initializeApp(config);
  const auth = A.getAuth(app);
  const db = F.getFirestore(app);

  // Everyone starts as an anonymous guest; signing in with Google keeps the same data.
  await new Promise((resolve) => {
    const stop = A.onAuthStateChanged(auth, (u) => { stop(); resolve(u); });
  });
  if (!auth.currentUser) await A.signInAnonymously(auth);
  try { await A.getRedirectResult(auth); } catch {}

  const me = () => auth.currentUser;
  // Guests play from this browser's own copy of their progress. Only signed-in players write to
  // the shared data: the leaderboard and the puzzle ratings. Signing in merges the local progress in.
  const guest = () => !me() || me().isAnonymous;
  const defaultName = () => me()?.displayName || localStorage.getItem('waterrest-name') || `Player ${me().uid.slice(0, 4).toUpperCase()}`;

  return {
    kind: 'firebase', shared: true, canRename: true,
    get canSignIn() { return !!me()?.isAnonymous; },
    label: () => me()?.isAnonymous
      ? 'Playing as a guest: your rating and progress are kept in this browser, but don’t count on the leaderboard or toward puzzle ratings. Sign in with Google to sync them and join the leaderboard.'
      : `Signed in as ${me().displayName || me().email || 'you'}. Progress syncs across your devices.`,
    async signIn() {
      const provider = new A.GoogleAuthProvider();
      const standalone = matchMedia('(display-mode: standalone)').matches;
      try {
        // Keep the guest's progress by linking it to the Google account.
        if (me()?.isAnonymous) await (standalone ? A.linkWithRedirect(me(), provider) : A.linkWithPopup(me(), provider));
        else await (standalone ? A.signInWithRedirect(auth, provider) : A.signInWithPopup(auth, provider));
      } catch (e) {
        // That Google account already has WaterRest data: switch to it (the app merges local progress).
        if (e?.code === 'auth/credential-already-in-use') {
          const cred = A.GoogleAuthProvider.credentialFromError(e);
          if (cred) await A.signInWithCredential(auth, cred);
        } else throw e;
      }
    },
    async rename(name) {
      const clean = String(name).trim().slice(0, 24);
      if (!clean) return;
      try { localStorage.setItem('waterrest-name', clean); } catch {}
      await F.setDoc(F.doc(db, 'players', me().uid), { name: clean }, { merge: true });
    },
    async loadProgress() {
      if (guest()) return null;
      const snap = await F.getDoc(F.doc(db, 'users', me().uid));
      return snap.exists() ? snap.data().progress ?? null : null;
    },
    async saveProgress(p) {
      if (guest()) return;
      await F.setDoc(F.doc(db, 'users', me().uid), { progress: JSON.parse(JSON.stringify(p)) });
    },
    async puzzleRatings() {
      const snap = await F.getDocs(F.collection(db, 'puzzles'));
      return new Map(snap.docs.map((d) => [d.id, d.data()]));
    },
    async recordPuzzle(id, delta, base) {
      if (guest()) return;
      const ref = F.doc(db, 'puzzles', id);
      await F.runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists() ? snap.data() : { r: base, n: 0 };
        tx.set(ref, { r: clamp(cur.r + delta), n: (cur.n || 0) + 1 });
      });
    },
    async savePlayer(p) {
      if (guest()) return;
      await F.setDoc(F.doc(db, 'players', me().uid), { name: defaultName(), rating: p.rating, n: p.n, solved: p.solved, badges: p.badges ?? 0, updated: Date.now() });
    },
    async leaderboard() {
      const q = F.query(F.collection(db, 'players'), F.orderBy('rating', 'desc'), F.limit(25));
      const snap = await F.getDocs(q);
      return snap.docs.map((d) => ({ id: d.id, ...d.data(), me: d.id === me().uid }));
    },
    async sendReport(item) {
      await F.addDoc(F.collection(db, 'reports'), { ...item, uid: me().uid });
      return 'cloud';
    },
  };
}
