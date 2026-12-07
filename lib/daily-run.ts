import {
  CHECKIN_EVERY_DAYS,
  SEND_WINDOW_MINUTES,
  addDays,
  buildAtMinutes,
  daysBetween,
  isDateKey,
  isValidTimeZone,
  localDate,
  localMinutes,
  moodFor,
  noteText,
  notificationPayload,
  parseSendAt,
} from "@/lib/daily";
import {
  type ComposeModel,
  type ReaderSignals,
  anthropicComposer,
  writeNote,
} from "@/lib/daily-writer";
import {
  type AdminDoc,
  type Plain,
  adminBearer,
  adminGet,
  adminLatest,
  adminList,
  adminWrite,
} from "@/lib/firestore-admin";
import { readerEntitlements } from "@/lib/server-auth";
import {
  type PushSubscriptionKeys,
  type VapidKeys,
  isAllowedPushEndpoint,
  sendPush,
  vapidKeysFromEnv,
} from "@/lib/webpush";

// The daily-note scheduler. One run every quarter hour walks the readers who turned the
// note on and, for each, in their own time zone:
//   - writes today's note once it is past 03:00 their time (or just before an earlier send
//     time), from this week's check-in, their reading, and what they wrote;
//   - sends it once it is past their chosen time.
// Every step is idempotent and guarded by a precondition, so overlapping or repeated runs
// never write two notes or send one twice.

export const SUBSCRIBERS = "dailySubscribers";

// Thrown when the note cannot run at all because a key is missing (VAPID or the service
// account), so the route can answer 503 rather than look like a crash.
export class DailyUnconfigured extends Error {}

export interface StoredSubscription extends PushSubscriptionKeys {
  addedAt?: Date | null;
}

export interface Subscriber {
  uid: string;
  enabled: boolean;
  sendAt: string;
  timeZone: string;
  email?: string;
  subscriptions: StoredSubscription[];
  updatedAt?: Date | null;
}

export function readSubscriber(doc: AdminDoc): Subscriber {
  const d = doc.data;
  const subs = Array.isArray(d.subscriptions) ? d.subscriptions : [];
  return {
    uid: doc.id,
    enabled: d.enabled === true,
    sendAt: typeof d.sendAt === "string" ? d.sendAt : "",
    timeZone: typeof d.timeZone === "string" ? d.timeZone : "",
    email: typeof d.email === "string" ? d.email : undefined,
    updatedAt: d.updatedAt instanceof Date ? d.updatedAt : null,
    subscriptions: subs.flatMap((s) => {
      if (!s || typeof s !== "object" || Array.isArray(s) || s instanceof Date)
        return [];
      const { endpoint, p256dh, auth, addedAt } = s as Record<string, Plain>;
      return typeof endpoint === "string" &&
        typeof p256dh === "string" &&
        typeof auth === "string"
        ? [
            {
              endpoint,
              p256dh,
              auth,
              addedAt: addedAt instanceof Date ? addedAt : null,
            },
          ]
        : [];
    }),
  };
}

export function subscriptionsToPlain(subs: StoredSubscription[]): Plain[] {
  return subs.map((s) => ({
    endpoint: s.endpoint,
    p256dh: s.p256dh,
    auth: s.auth,
    addedAt: s.addedAt ?? new Date(),
  }));
}

function str(v: Plain | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function dateOf(v: Plain | undefined): Date | null {
  return v instanceof Date ? v : null;
}

// Gather what the writer needs about one reader. Everything is read with the scheduler's
// service account, under the reader's own uid only.
export async function gatherSignals(
  sub: Subscriber,
  today: string,
): Promise<ReaderSignals> {
  const base = `users/${sub.uid}`;
  const yesterday = addDays(today, -1);
  const [checkins, lastRead, progress, highlights, state, entries, notes] =
    await Promise.all([
      adminLatest(`${base}/checkins`, "date", 1),
      adminGet(`${base}/state/lastRead`),
      adminGet(`${base}/state/progress`),
      adminGet(`${base}/state/highlights`),
      adminGet(`${base}/state/daily`),
      adminLatest(`${base}/entries`, "createdAt", 5),
      adminLatest(`${base}/daily`, "date", 14),
    ]);

  // Check-ins are weekly: the latest one counts for the week after it.
  const latest = checkins[0];
  const checkDoc =
    latest &&
    isDateKey(latest.id) &&
    daysBetween(latest.id, today) >= 0 &&
    daysBetween(latest.id, today) < CHECKIN_EVERY_DAYS
      ? latest
      : undefined;
  const checkin = checkDoc
    ? {
        date: checkDoc.id,
        mood: moodFor(checkDoc.data.mood),
        note: str(checkDoc.data.note)?.trim() || undefined,
      }
    : null;

  const readingId = str(lastRead?.data.readingId);
  const sceneMap = progress?.data.scene;
  const scene =
    readingId &&
    sceneMap &&
    typeof sceneMap === "object" &&
    !Array.isArray(sceneMap) &&
    !(sceneMap instanceof Date) &&
    typeof sceneMap[readingId] === "number"
      ? (sceneMap[readingId] as number)
      : 0;

  const weekAgo = Date.now() - 7 * 86_400_000;
  const writing: ReaderSignals["writing"] = [];
  for (const entry of entries) {
    const created = dateOf(entry.data.createdAt);
    const text = str(entry.data.text)?.trim();
    if (!text || !created || created.getTime() < weekAgo) continue;
    writing.push({
      kind: "journal",
      text,
      where: str(entry.data.readingTitle),
    });
  }
  const noteMap = highlights?.data.notes;
  if (
    noteMap &&
    typeof noteMap === "object" &&
    !Array.isArray(noteMap) &&
    !(noteMap instanceof Date)
  ) {
    for (const [key, value] of Object.entries(noteMap).slice(-3)) {
      if (typeof value !== "string" || !value.trim()) continue;
      const [, passageRef, verse] = key.split("|");
      writing.push({
        kind: "note",
        text: value.trim(),
        where: passageRef ? `${passageRef}, verse ${verse}` : undefined,
      });
    }
  }

  const previousDoc = notes.find((n) => n.id === yesterday);
  const previous = previousDoc
    ? {
        ref: str(previousDoc.data.verseRef) ?? str(previousDoc.data.ref) ?? "",
        verse:
          str(previousDoc.data.verseText) ?? str(previousDoc.data.line) ?? "",
        question: str(previousDoc.data.question) ?? "",
        opened: Boolean(dateOf(previousDoc.data.openedAt)),
        answered: Boolean(dateOf(previousDoc.data.completedAt)),
      }
    : null;

  // The last day they showed up: opened the app, checked in, read, wrote, opened a note,
  // or changed their note settings.
  const tz = sub.timeZone;
  const activeDays: string[] = [];
  if (checkDoc) activeDays.push(checkDoc.id);
  const lastOpen = str(state?.data.lastOpenDate);
  if (isDateKey(lastOpen)) activeDays.push(lastOpen);
  const readAt = dateOf(lastRead?.data.updatedAt);
  if (readAt) activeDays.push(localDate(tz, readAt));
  for (const entry of entries) {
    const at = dateOf(entry.data.createdAt);
    if (at) activeDays.push(localDate(tz, at));
  }
  for (const note of notes) {
    const at = dateOf(note.data.openedAt);
    if (at) activeDays.push(localDate(tz, at));
  }
  if (sub.updatedAt) activeDays.push(localDate(tz, sub.updatedAt));
  const lastActive = activeDays.sort().pop();

  return {
    today,
    checkin,
    lastRead: readingId ? { readingId, scene } : null,
    writing,
    previous,
    recentReadingIds: new Set(
      notes.flatMap((n) => {
        const id = str(n.data.readingId);
        return id ? [id] : [];
      }),
    ),
    daysAway: lastActive ? Math.max(0, daysBetween(lastActive, today)) : 0,
    hasHistory: Boolean(readingId || entries.length || notes.length),
  };
}

export interface RunStats {
  readers: number;
  written: number;
  sent: number;
  failed: number;
  skipped: number;
  errors: number;
  stoppedEarly: boolean;
}

async function sendNote(
  sub: Subscriber,
  note: AdminDoc,
  keys: VapidKeys,
): Promise<"sent" | "failed"> {
  const d = note.data;
  const { text, cite } = noteText({
    verseText: str(d.verseText),
    verseRef: str(d.verseRef),
    line: str(d.line) ?? "",
    ref: str(d.ref) ?? "",
  });
  const payload = notificationPayload({
    line: text,
    ref: cite,
    bookId: str(d.bookId) ?? "",
    readingId: str(d.readingId) ?? "",
    sceneIndex: typeof d.sceneIndex === "number" ? d.sceneIndex : 0,
    date: note.id,
  });
  const keep: StoredSubscription[] = [];
  let delivered = false;
  for (const subscription of sub.subscriptions) {
    if (!isAllowedPushEndpoint(subscription.endpoint)) continue;
    try {
      const result = await sendPush(subscription, payload, keys, {
        topic: "strata-daily",
      });
      if (result.ok) delivered = true;
      if (result.ok || !result.gone) keep.push(subscription);
    } catch (err) {
      console.error("daily note: push failed", err);
      keep.push(subscription);
    }
  }
  // Forget devices the push service says are gone (the app was removed or permission was
  // revoked), so they are not retried every day.
  if (keep.length !== sub.subscriptions.length) {
    await adminWrite(
      `${SUBSCRIBERS}/${sub.uid}`,
      { subscriptions: subscriptionsToPlain(keep) },
      { mergeFields: ["subscriptions"], exists: true },
    );
  }
  return delivered ? "sent" : "failed";
}

async function processReader(
  sub: Subscriber,
  now: Date,
  ctx: {
    keys: VapidKeys;
    model: ComposeModel | null;
    bearer: string;
    stats: RunStats;
  },
): Promise<void> {
  const sendAt = parseSendAt(sub.sendAt);
  if (
    !sub.enabled ||
    sub.subscriptions.length === 0 ||
    sendAt === null ||
    !isValidTimeZone(sub.timeZone)
  ) {
    return;
  }
  ctx.stats.readers++;
  const today = localDate(sub.timeZone, now);
  const minutes = localMinutes(sub.timeZone, now);
  const path = `users/${sub.uid}/daily/${today}`;
  let note = await adminGet(path);

  if (!note) {
    if (minutes < buildAtMinutes(sendAt)) return;
    // Too late for today's note (turned on in the evening, or after an outage). Tomorrow's
    // is the next one; nothing is written, so nothing arrives at an odd hour.
    if (minutes > sendAt + SEND_WINDOW_MINUTES) return;
    const signals = await gatherSignals(sub, today);
    const canRead = await readerEntitlements(ctx.bearer, sub.uid, sub.email);
    const written = await writeNote(
      signals,
      canRead,
      ctx.model,
      `${sub.uid}:${today}`,
    );
    if (!written) return;
    const { candidate } = written;
    const created = await adminWrite(
      path,
      {
        date: today,
        bookId: candidate.bookId,
        readingId: candidate.readingId,
        passageRef: candidate.passageRef,
        sceneIndex: candidate.sceneIndex,
        ref: candidate.ref,
        verse: written.verse,
        verseText: written.verseText,
        verseRef: written.verseRef,
        question: written.question,
        source: written.source,
        care: written.care,
        status: "scheduled",
        sendAt: sub.sendAt,
        createdAt: now,
      },
      { exists: false },
    );
    if (!created) return; // another run wrote it first
    ctx.stats.written++;
    note = await adminGet(path);
    if (!note) return;
  }

  if (note.data.status !== "scheduled" || minutes < sendAt) return;
  if (minutes > sendAt + SEND_WINDOW_MINUTES) {
    await adminWrite(
      path,
      { status: "skipped" },
      { mergeFields: ["status"], updateTime: note.updateTime },
    );
    ctx.stats.skipped++;
    return;
  }
  // Claim the send. If another run already moved the note on, this fails and we stop.
  const claimed = await adminWrite(
    path,
    { status: "sending" },
    { mergeFields: ["status"], updateTime: note.updateTime },
  );
  if (!claimed) return;
  const outcome = await sendNote(sub, note, ctx.keys);
  await adminWrite(
    path,
    { status: outcome, sentAt: new Date() },
    { mergeFields: ["status", "sentAt"] },
  );
  if (outcome === "sent") ctx.stats.sent++;
  else ctx.stats.failed++;
}

// Walk every subscriber once. Stops starting new readers when the time budget is spent; the
// next run (a quarter hour later) picks up where this one could not reach.
export async function runDaily(
  now = new Date(),
  budgetMs = 240_000,
): Promise<RunStats> {
  const stats: RunStats = {
    readers: 0,
    written: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    errors: 0,
    stoppedEarly: false,
  };
  const keys = vapidKeysFromEnv();
  if (!keys) throw new DailyUnconfigured("VAPID keys are not configured.");
  const started = Date.now();
  const ctx = {
    keys,
    model: anthropicComposer(),
    bearer: await adminBearer(),
    stats,
  };
  let pageToken: string | undefined;
  do {
    const page = await adminList(SUBSCRIBERS, pageToken, 100);
    for (const doc of page.docs) {
      if (Date.now() - started > budgetMs) {
        stats.stoppedEarly = true;
        return stats;
      }
      try {
        await processReader(readSubscriber(doc), now, ctx);
      } catch (err) {
        stats.errors++;
        console.error(`daily note: reader ${doc.id} failed`, err);
      }
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return stats;
}
