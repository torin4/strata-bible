import {
  CHECKIN_NOTE_MAX,
  DEFAULT_SEND_AT,
  type DailyNote,
  type MoodKey,
  type NoteSource,
  type NoteStatus,
} from "@/lib/daily";
import { auth, db } from "@/lib/firebase";
import {
  type Unsubscribe,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore";

// The browser side of the daily note: the check-in, the day's open/skip marks, reading and
// marking a note, and turning push on or off for this device. Firestore paths mirror the
// security rules (users/{uid}/checkins, users/{uid}/daily, users/{uid}/state/daily).

// ---------------------------------------------------------------------------
// Check-ins
// ---------------------------------------------------------------------------

export interface Checkin {
  mood: MoodKey;
  note?: string;
  date: string;
}

export async function saveCheckin(
  uid: string,
  date: string,
  mood: MoodKey,
  note: string,
): Promise<void> {
  if (!db) throw new Error("Firestore is not configured.");
  const trimmed = note.trim().slice(0, CHECKIN_NOTE_MAX);
  await setDoc(doc(db, "users", uid, "checkins", date), {
    mood,
    date,
    createdAt: serverTimestamp(),
    ...(trimmed ? { note: trimmed } : {}),
  });
}

export function subscribeCheckin(
  uid: string,
  date: string,
  onChange: (checkin: Checkin | null) => void,
): Unsubscribe {
  if (!db) {
    onChange(null);
    return () => {};
  }
  return onSnapshot(
    doc(db, "users", uid, "checkins", date),
    (snap) => {
      const data = snap.exists() ? snap.data() : null;
      onChange(
        data && typeof data.mood === "string"
          ? {
              mood: data.mood as MoodKey,
              note: typeof data.note === "string" ? data.note : undefined,
              date,
            }
          : null,
      );
    },
    () => onChange(null),
  );
}

// The reader's most recent check-in, whatever day it was. Check-ins are asked about once a
// week, so this is what decides whether to ask again.
export function subscribeLatestCheckin(
  uid: string,
  onChange: (checkin: Checkin | null) => void,
): Unsubscribe {
  if (!db) {
    onChange(null);
    return () => {};
  }
  return onSnapshot(
    query(
      collection(db, "users", uid, "checkins"),
      orderBy("date", "desc"),
      limit(1),
    ),
    (snap) => {
      const d = snap.docs[0];
      const data = d?.data();
      onChange(
        d && data && typeof data.mood === "string"
          ? {
              mood: data.mood as MoodKey,
              note: typeof data.note === "string" ? data.note : undefined,
              date: d.id,
            }
          : null,
      );
    },
    () => onChange(null),
  );
}

// Delete every check-in the reader has made. They are used only for their own notes, and
// this is how a reader takes them back.
export async function deleteAllCheckins(uid: string): Promise<number> {
  if (!db) return 0;
  const database = db;
  const snap = await getDocs(collection(database, "users", uid, "checkins"));
  await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
  return snap.size;
}

// ---------------------------------------------------------------------------
// The day's marks: when the reader last opened the app, and a skipped check-in.
// ---------------------------------------------------------------------------

export interface DailyState {
  lastOpenDate?: string;
  skippedOn?: string;
}

export function subscribeDailyState(
  uid: string,
  onChange: (state: DailyState | null) => void,
): Unsubscribe {
  if (!db) {
    onChange({});
    return () => {};
  }
  return onSnapshot(
    doc(db, "users", uid, "state", "daily"),
    (snap) => {
      const data = snap.exists() ? snap.data() : {};
      onChange({
        lastOpenDate:
          typeof data.lastOpenDate === "string" ? data.lastOpenDate : undefined,
        skippedOn:
          typeof data.skippedOn === "string" ? data.skippedOn : undefined,
      });
    },
    () => onChange(null),
  );
}

export async function setDailyState(
  uid: string,
  partial: DailyState,
): Promise<void> {
  if (!db) return;
  await setDoc(doc(db, "users", uid, "state", "daily"), partial, {
    merge: true,
  });
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

function toDate(value: unknown): Date | null {
  return value && typeof (value as { toDate?: unknown }).toDate === "function"
    ? (value as { toDate: () => Date }).toDate()
    : null;
}

export function subscribeNote(
  uid: string,
  date: string,
  onChange: (note: DailyNote | null) => void,
): Unsubscribe {
  if (!db) {
    onChange(null);
    return () => {};
  }
  return onSnapshot(
    doc(db, "users", uid, "daily", date),
    (snap) => {
      const d = snap.exists()
        ? snap.data({ serverTimestamps: "estimate" })
        : null;
      if (!d || typeof d.readingId !== "string") {
        onChange(null);
        return;
      }
      onChange({
        date,
        bookId: String(d.bookId ?? ""),
        readingId: d.readingId,
        passageRef: String(d.passageRef ?? ""),
        sceneIndex: typeof d.sceneIndex === "number" ? d.sceneIndex : 0,
        ref: String(d.ref ?? ""),
        verse: typeof d.verse === "number" ? d.verse : undefined,
        verseText: typeof d.verseText === "string" ? d.verseText : undefined,
        verseRef: typeof d.verseRef === "string" ? d.verseRef : undefined,
        line: String(d.line ?? ""),
        question: String(d.question ?? ""),
        source: (d.source ?? "reading") as NoteSource,
        care: d.care === true,
        status: (d.status ?? "scheduled") as NoteStatus,
        sendAt: String(d.sendAt ?? ""),
        sentAt: toDate(d.sentAt),
        openedAt: toDate(d.openedAt),
        completedAt: toDate(d.completedAt),
      });
    },
    () => onChange(null),
  );
}

export async function markNote(
  uid: string,
  date: string,
  field: "openedAt" | "completedAt",
): Promise<void> {
  if (!db) return;
  await updateDoc(doc(db, "users", uid, "daily", date), {
    [field]: serverTimestamp(),
  });
}

// ---------------------------------------------------------------------------
// Push on this device
// ---------------------------------------------------------------------------

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window &&
    Boolean(VAPID_PUBLIC_KEY)
  );
}

// iPhone and iPad only allow web push for an app opened from the Home Screen (iOS 16.4+).
export function isIos(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function keyBytes(base64url: string) {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  if (process.env.NODE_ENV !== "production") {
    throw new Error(
      "Notifications need the production build's service worker.",
    );
  }
  return navigator.serviceWorker.register("/sw.js");
}

// Take the day's notification off the lock screen and out of Notification Center once the
// reader has the app open: the verse is on the home page now, so the notification has done
// its job. Quietly does nothing where the browser cannot list notifications.
export async function clearDailyNotifications(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg || typeof reg.getNotifications !== "function") return;
  const shown = await reg.getNotifications({ tag: "strata-daily" });
  for (const n of shown) n.close();
}

export async function currentPushEndpoint(): Promise<string | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return sub?.endpoint ?? null;
}

export interface DailySettings {
  configured: boolean;
  enabled: boolean;
  sendAt: string;
  timeZone: string | null;
  devices: number;
  thisDevice: boolean | null;
}

async function api(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  body?: unknown,
  query = "",
): Promise<DailySettings> {
  const user = auth?.currentUser;
  if (!user) throw new Error("Sign in first.");
  const token = await user.getIdToken();
  const res = await fetch(`/api/daily/subscription${query}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Partial<DailySettings>;
  if (res.status === 503 || data.configured === false) {
    return {
      configured: false,
      enabled: false,
      sendAt: DEFAULT_SEND_AT,
      timeZone: null,
      devices: 0,
      thisDevice: null,
    };
  }
  if (!res.ok) throw new Error(`Daily settings failed: ${res.status}`);
  return data as DailySettings;
}

export async function getDailySettings(): Promise<DailySettings> {
  const endpoint = await currentPushEndpoint().catch(() => null);
  return api(
    "GET",
    undefined,
    endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : "",
  );
}

export type EnableResult =
  | { ok: true; settings: DailySettings }
  | {
      ok: false;
      reason: "unsupported" | "install-first" | "denied" | "failed";
    };

// Ask for permission, subscribe this browser, and register it with the server. Must run
// from a tap: browsers only show the permission prompt in response to a user gesture.
export async function enableDaily(sendAt: string): Promise<EnableResult> {
  if (isIos() && !isStandalone()) return { ok: false, reason: "install-first" };
  if (!pushSupported() || !VAPID_PUBLIC_KEY) {
    return { ok: false, reason: "unsupported" };
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return { ok: false, reason: "denied" };
  try {
    const reg = await registration();
    await navigator.serviceWorker.ready;
    const subscription =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes(VAPID_PUBLIC_KEY),
      }));
    const settings = await api("POST", {
      subscription: subscription.toJSON(),
      sendAt,
      timeZone: deviceTimeZone(),
    });
    return { ok: true, settings };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

export async function disableDaily(): Promise<DailySettings> {
  const reg = pushSupported()
    ? await navigator.serviceWorker.getRegistration()
    : undefined;
  const subscription = await reg?.pushManager.getSubscription();
  const settings = await api("DELETE", {
    endpoint: subscription?.endpoint,
  });
  await subscription?.unsubscribe().catch(() => false);
  return settings;
}

export async function updateDailyTime(sendAt: string): Promise<DailySettings> {
  return api("PATCH", { sendAt, timeZone: deviceTimeZone() });
}
