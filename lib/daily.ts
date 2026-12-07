import type { ThemeKey } from "@/content/themes";

// The daily note: shared shapes and pure helpers for the check-in, the nightly writer, and
// the page a notification opens. No Firebase and no server code here, so the client and the
// scheduler agree on dates, moods, and links from one place.

// ---------------------------------------------------------------------------
// The check-in: "How are you right now?"
// ---------------------------------------------------------------------------

export type MoodKey =
  | "anxious"
  | "grieving"
  | "grateful"
  | "tired"
  | "deciding"
  | "struggling-with-someone"
  | "lonely"
  | "god-feels-far"
  | "okay";

export interface Mood {
  key: MoodKey;
  label: string; // the chip, in the reader's own words
  // The find-index themes this mood reaches for. Empty means "no particular need": the
  // note then comes from what the reader is already reading.
  themes: ThemeKey[];
  // Words that would name this need outright. A lock-screen line may not use them, because
  // anyone holding the phone can read it.
  lockWords: string[];
}

export const MOODS: Mood[] = [
  {
    key: "anxious",
    label: "Anxious",
    themes: ["fear", "control", "fear-of-loss"],
    lockWords: [
      "anxious",
      "anxiety",
      "worried",
      "worry",
      "afraid",
      "fear",
      "scared",
      "panic",
      "stress",
      "stressed",
      "nervous",
    ],
  },
  {
    key: "grieving",
    label: "Grieving",
    themes: ["grief", "fear-of-loss"],
    lockWords: [
      "grief",
      "grieving",
      "grieve",
      "mourning",
      "mourn",
      "loss",
      "lost",
      "death",
      "died",
      "bereaved",
      "gone",
    ],
  },
  {
    key: "tired",
    label: "Tired",
    themes: ["waiting", "powerlessness", "limits"],
    lockWords: [
      "tired",
      "exhausted",
      "exhaustion",
      "burnout",
      "worn",
      "drained",
      "depleted",
    ],
  },
  {
    key: "deciding",
    label: "Facing a decision",
    themes: ["calling", "doubt", "control"],
    lockWords: [
      "decision",
      "decide",
      "deciding",
      "choice",
      "choose",
      "choosing",
      "torn",
    ],
  },
  {
    key: "struggling-with-someone",
    label: "Struggling with someone",
    themes: ["anger", "injustice", "the-outsider"],
    lockWords: [
      "struggling",
      "conflict",
      "fight",
      "fighting",
      "argument",
      "angry",
      "anger",
      "resent",
      "resentment",
      "betrayed",
      "someone",
    ],
  },
  {
    key: "lonely",
    label: "Lonely",
    themes: ["loneliness", "overlooked"],
    lockWords: [
      "lonely",
      "loneliness",
      "alone",
      "isolated",
      "unseen",
      "forgotten",
    ],
  },
  {
    key: "god-feels-far",
    label: "God feels far",
    themes: ["god-feels-absent", "doubt"],
    lockWords: [
      "far",
      "distant",
      "absent",
      "abandoned",
      "forsaken",
      "silent",
      "silence",
    ],
  },
  {
    key: "grateful",
    label: "Grateful",
    themes: ["deliverance", "starting-over"],
    lockWords: [],
  },
  { key: "okay", label: "Doing okay", themes: [], lockWords: [] },
];

const MOOD_BY_KEY = new Map(MOODS.map((mood) => [mood.key, mood]));

export function moodFor(key: unknown): Mood | undefined {
  return typeof key === "string" ? MOOD_BY_KEY.get(key as MoodKey) : undefined;
}

// The optional sentence a reader can add. Short on purpose: a line, not a journal entry.
export const CHECKIN_NOTE_MAX = 280;

// The check-in is asked about once a week, not every day. One answer shapes the notes for
// the week after it; the reader can always check in sooner from the menu.
export const CHECKIN_EVERY_DAYS = 7;

// Whether to ask again: no check-in in the last week, and not turned down in the last week.
export function checkinDue(
  today: string,
  lastCheckin: string | null | undefined,
  skippedOn: string | null | undefined,
): boolean {
  const recent = (day: string | null | undefined) =>
    isDateKey(day) && daysBetween(day, today) < CHECKIN_EVERY_DAYS;
  return !recent(lastCheckin) && !recent(skippedOn);
}

// ---------------------------------------------------------------------------
// Schedule: send time and the reader's own calendar day.
// ---------------------------------------------------------------------------

export const DEFAULT_SEND_AT = "07:30";

// The writer runs in the small hours of the reader's own day, after the day before has
// closed, so the note can build on the whole of yesterday.
export const BUILD_AT_MINUTES = 3 * 60;

// A note that could not go out within this long after its time is dropped rather than
// arriving hours late (after an outage, say). Tomorrow's note is the next chance.
export const SEND_WINDOW_MINUTES = 6 * 60;

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function parseSendAt(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function parts(timeZone: string, at: Date): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at)) {
    out[part.type] = part.value;
  }
  return out;
}

// The reader's calendar date ("2026-12-02") in their own time zone.
export function localDate(timeZone: string, at: Date = new Date()): string {
  const p = parts(timeZone, at);
  return `${p.year}-${p.month}-${p.day}`;
}

// Minutes since local midnight in the reader's time zone.
export function localMinutes(timeZone: string, at: Date = new Date()): number {
  const p = parts(timeZone, at);
  return Number(p.hour) * 60 + Number(p.minute);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T12:00:00Z`);
  const b = Date.parse(`${to}T12:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

export function isDateKey(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

// When the writer should run for a reader today: normally 03:00, but never after their send
// time (a reader who wants the note at 02:00 gets it written half an hour before).
export function buildAtMinutes(sendAt: number): number {
  return Math.max(0, Math.min(BUILD_AT_MINUTES, sendAt - 30));
}

// ---------------------------------------------------------------------------
// The note itself.
// ---------------------------------------------------------------------------

// Where a note came from, which also sets its tone.
//   checkin: built from this week's "How are you?" answer and their reading
//   reading: no check-in, so it follows what they have been reading
//   start:   a new reader with no history, from where they are about to read
//   return:  they have been away a few days; a lighter note, a way back in
export type NoteSource = "checkin" | "reading" | "start" | "return";

export type NoteStatus =
  | "scheduled"
  | "sending"
  | "sent"
  | "failed"
  | "skipped";

export interface DailyNote {
  date: string;
  bookId: string;
  readingId: string;
  passageRef: string;
  sceneIndex: number;
  ref: string; // the passage's display reference, e.g. "Psalm 13" or "Genesis 32:22–32"
  // The verse on the lock screen, word for word from the BSB, and its citation. Notes
  // written before verses were sent have only `line`, an authored sentence.
  verse?: number;
  verseText?: string;
  verseRef?: string;
  line: string;
  question: string; // the short question waiting on the response layer
  source: NoteSource;
  care: boolean; // show crisis support on the note's page
  status: NoteStatus;
  sendAt: string; // "HH:MM" in the reader's time zone, as it stood when the note was written
  sentAt?: Date | null;
  openedAt?: Date | null;
  completedAt?: Date | null;
}

export const NOTE_LINE_MAX = 120;
// A verse longer than this is cut off on most lock screens, so shorter ones are preferred.
export const NOTE_VERSE_MAX = 200;
export const NOTE_QUESTION_MAX = 200;
export const NOTIFICATION_TITLE = "STRATA";

// The page a note opens: the passage's scene, carrying the note's date so the reader shows
// the note's question on the response layer.
export function noteHref(note: {
  bookId: string;
  readingId: string;
  sceneIndex: number;
  date: string;
}): string {
  const params = new URLSearchParams();
  if (note.sceneIndex > 0) params.set("s", String(note.sceneIndex));
  params.set("daily", note.date);
  return `/read/${note.bookId}/${note.readingId}?${params}`;
}

// The reference shown under the line. Passage refs inside a book are often bare ("32:22–32"),
// so they take the book's name; refs that already name a book ("Psalm 13", "1 Kings 3:5")
// stand alone.
export function displayRef(bookTitle: string, passageRef: string): string {
  return /^\d+(?::|[–-]|\s*\(|$)/.test(passageRef)
    ? `${bookTitle} ${passageRef}`
    : passageRef;
}

// The citation for one verse of a passage: "Genesis 15:6", "Psalm 13:5". A passage that
// crosses chapters cannot say which chapter a verse number belongs to, so it keeps the
// passage's own reference.
export function verseCitation(
  bookTitle: string,
  passageRef: string,
  verse: number,
): string {
  const full = displayRef(bookTitle, passageRef)
    .replace(/\s*\([^)]*\)\s*$/, "")
    .trim();
  const match = /^(.*?\s|)(\d+)(?::[\d–-]+)?$/.exec(full);
  return match ? `${match[1]}${match[2]}:${verse}` : full;
}

// The text a note puts on the lock screen and its citation: the verse when the note has one,
// the authored line on older notes.
export function noteText(note: {
  verseText?: string;
  verseRef?: string;
  line: string;
  ref: string;
}): { text: string; cite: string } {
  return note.verseText
    ? { text: note.verseText, cite: note.verseRef || note.ref }
    : { text: note.line, cite: note.ref };
}

// The push payload. The lock screen shows the title and body; the url is for the tap.
export function notificationPayload(note: {
  line: string;
  ref: string;
  bookId: string;
  readingId: string;
  sceneIndex: number;
  date: string;
}): { title: string; body: string; url: string; tag: string } {
  return {
    title: NOTIFICATION_TITLE,
    body: `${note.line}\n${note.ref}`,
    url: noteHref(note),
    tag: "strata-daily",
  };
}

// ---------------------------------------------------------------------------
// Lock-screen privacy. A notification is read by anyone holding the phone, so its line must
// never name the reader's struggle or echo what they wrote.
// ---------------------------------------------------------------------------

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .split(/[^a-z']+/)
    .filter(Boolean);
}

function shingles(list: string[], size: number): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + size <= list.length; i++) {
    out.add(list.slice(i, i + size).join(" "));
  }
  return out;
}

// True when a line is fit for the lock screen: it shares no three-word run with anything the
// reader wrote, and uses none of the words that would name their need (`sensitiveWords`, from
// the chosen mood and its synonyms). Matching is on whole words, case-insensitive.
export function isLockScreenSafe(
  line: string,
  privateTexts: string[],
  sensitiveWords: Iterable<string>,
): boolean {
  const lineWords = words(line);
  const sensitive = new Set([...sensitiveWords].map((w) => w.toLowerCase()));
  if (lineWords.some((w) => sensitive.has(w))) return false;
  const lineShingles = shingles(lineWords, 3);
  for (const text of privateTexts) {
    for (const s of shingles(words(text), 3)) {
      if (lineShingles.has(s)) return false;
    }
  }
  return true;
}

// Tidy model text into STRATA's house style for a single line: no em or en dashes (the
// author's rule), no wrapping quotes, no line breaks, collapsed spaces.
export function tidyLine(text: string): string {
  return text
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["“'‘]+|["”'’]+$/g, "")
    .trim();
}
