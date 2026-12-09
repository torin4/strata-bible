import { type FirebaseApp, getApp, getApps, initializeApp } from "firebase/app";
import { type Auth, getAuth } from "firebase/auth";
import {
  type Firestore,
  clearIndexedDbPersistence,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  terminate,
  waitForPendingWrites,
} from "firebase/firestore";

// Firebase web config is public by design; it lives in NEXT_PUBLIC_* env vars. Per-user
// access is enforced by Firestore security rules, not by hiding these values.
const config = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

// The reader must stay fully usable with no backend. Firebase only initializes when the
// config is present; otherwise auth and db are null and the UI shows a "not configured"
// state instead of crashing.
export const isFirebaseConfigured = Boolean(
  config.apiKey && config.projectId && config.appId,
);

let app: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;

if (isFirebaseConfigured) {
  app = getApps().length
    ? getApp()
    : initializeApp(config as Record<string, string>);
  authInstance = getAuth(app);
  // In the browser, Firestore keeps an offline copy in IndexedDB, so the journal, highlights
  // and progress open without a connection and writes made offline sync later. Shared
  // across tabs. On the server there is no IndexedDB, so it stays in memory.
  dbInstance =
    typeof window === "undefined"
      ? getFirestore(app)
      : initializeFirestore(app, {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        });
}

export const auth = authInstance;
export const db = dbInstance;

// On sign-out, the offline copy of the reader's data leaves the device with them. Unsynced
// writes get a few seconds to go out first. Firestore cannot be used again after this, so
// the caller reloads the page.
export async function clearLocalData(): Promise<void> {
  if (!dbInstance) return;
  const database = dbInstance;
  await Promise.race([
    waitForPendingWrites(database).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
  await terminate(database);
  await clearIndexedDbPersistence(database).catch(() => {});
}
