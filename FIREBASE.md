# Turning on sync, puzzle ratings and the leaderboard (Firebase)

Without this, WaterRest saves everything in the browser. With it, progress follows each player across devices, puzzle ratings learn from everyone's answers, and there's a leaderboard.

## 1. Create the project

1. Go to the [Firebase console](https://console.firebase.google.com) and create a project (Analytics isn't needed).
2. **Build → Authentication → Get started.** Under *Sign-in method*, enable **Anonymous** and **Google**.
3. **Build → Firestore Database → Create database.** Start in production mode, pick a region close to you.
4. **Project settings → General → Your apps → Web app.** Register an app named WaterRest (no Hosting needed here) and copy the `firebaseConfig` object.

## 2. Connect the app

Paste the config into `app/firebase-config.js`:

```js
export default {
  apiKey: '...',
  authDomain: 'your-project.firebaseapp.com',
  projectId: 'your-project',
  appId: '...',
};
```

These values identify the project; they aren't secrets. Access is controlled by the security rules.

## 3. Deploy the security rules

Either paste `firestore.rules` into **Firestore → Rules** and publish, or with the CLI:

```
npm install -g firebase-tools
firebase login
firebase use --add            # pick your project
firebase deploy --only firestore:rules
```

## 4. Allow your domain

**Authentication → Settings → Authorized domains:** add where the app lives, for example `your-name.github.io`. `localhost` and the Firebase Hosting domains are allowed already.

## 5. Host it

- **GitHub Pages:** push; the workflow deploys `app/`.
- **Firebase Hosting:** `firebase deploy --only hosting` serves `app/` at `your-project.web.app`.

## What players see

- Everyone starts as a guest. A guest's rating, streaks and badges live in that browser only, and don't touch shared data: guests aren't on the leaderboard and don't move puzzle ratings.
- **Progress → Sign in with Google** merges the browser's progress into the account, syncs it across devices, and adds the player to the leaderboard. From then on, their attempts also move the shared puzzle ratings.
- The Firestore rules enforce this: only signed-in (non-anonymous) accounts can write leaderboard rows or puzzle ratings.
- **Progress → Leaderboard** shows the top 25 by rating. Players can change the name shown there.
- Reports land in the `reports` collection in the Firestore console.

## Limits worth knowing

Ratings are computed in the browser and the rules only bound each change (a puzzle moves at most 40 points per attempt, ratings stay between 100 and 3500). That keeps honest play accurate, but a determined player could still fake their own rating. For a friends-and-table leaderboard that's fine. A public competitive ladder would need the rating update moved into a Cloud Function.
