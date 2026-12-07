import { suggestsRisk } from "@/lib/care";
import { COMPANION_MODEL } from "@/lib/companion-server";
import {
  type Mood,
  NOTE_QUESTION_MAX,
  NOTE_VERSE_MAX,
  type NoteSource,
  daysBetween,
  isLockScreenSafe,
  tidyLine,
  verseCitation,
} from "@/lib/daily";
import {
  type Candidate,
  candidateExists,
  mergeCandidates,
  readingCandidates,
  startCandidates,
  themedCandidates,
} from "@/lib/daily-candidates";
import type { Reading } from "@/lib/types";
import Anthropic from "@anthropic-ai/sdk";

// Writes one reader's daily note: picks a real passage that meets them where they are and
// one verse from it for their lock screen, plus the short question that waits on the
// passage's response layer. The verse is always the BSB text from the app's own content,
// never words the model wrote. Pure apart from the model call, so the scheduler
// gathers the reader's signals and this decides; tests drive it with a stub model.

export interface ReaderSignals {
  today: string;
  // Their latest check-in from the past week. Check-ins are weekly, so one answer shapes
  // every note until the next.
  checkin: { mood?: Mood; note?: string; date: string } | null;
  lastRead: { readingId: string; scene: number } | null;
  // Short excerpts of what they wrote recently: journal responses and verse notes. Private:
  // shown to the model for context only, never quoted on the lock screen.
  writing: { kind: "journal" | "note"; text: string; where?: string }[];
  // Yesterday's note, so today's can continue from it.
  previous: {
    ref: string;
    verse: string; // the verse it sent (or, on older notes, its authored line)
    question: string;
    opened: boolean;
    answered: boolean;
  } | null;
  recentReadingIds: Set<string>;
  daysAway: number; // whole days since they last opened the app or checked in
  hasHistory: boolean;
}

export interface WrittenNote {
  candidate: Candidate;
  verse: number;
  verseText: string;
  verseRef: string;
  question: string;
  source: NoteSource;
  care: boolean;
}

export type ComposeModel = (input: {
  system: string;
  user: string;
  keys: string[];
}) => Promise<{ choice?: unknown; verse?: unknown; question?: unknown } | null>;

// After this many days with no visit and no check-in, the note turns gentle: a way back in,
// not a lesson. Two full missed days (opened Monday, nothing Tuesday or Wednesday, note
// Thursday morning) is three days away.
export const RETURN_AFTER_DAYS = 3;

// A long absence comes first: a check-in from earlier in the week matters less than a gentle
// way back in.
export function chooseSource(signals: ReaderSignals): NoteSource {
  if (signals.hasHistory && signals.daysAway >= RETURN_AFTER_DAYS) {
    return "return";
  }
  if (signals.checkin) return "checkin";
  if (signals.lastRead) return "reading";
  return "start";
}

export function candidatesFor(
  source: NoteSource,
  signals: ReaderSignals,
  canRead: (reading: Reading) => boolean,
  seed: string,
): Candidate[] {
  const recent = signals.recentReadingIds;
  const reading = () =>
    readingCandidates(signals.lastRead, { canRead, max: 4 });
  let lists: Candidate[][];
  switch (source) {
    case "checkin": {
      const themes = signals.checkin?.mood?.themes ?? [];
      lists = themes.length
        ? [
            themedCandidates(themes, {
              canRead,
              recentReadingIds: recent,
              seed,
              max: 10,
            }),
            reading(),
          ]
        : [
            reading(),
            themedCandidates(["starting-over", "deliverance"], {
              canRead,
              recentReadingIds: recent,
              seed,
              max: 4,
            }),
          ];
      break;
    }
    case "return":
      lists = [
        reading(),
        themedCandidates(["starting-over", "waiting"], {
          canRead,
          recentReadingIds: recent,
          seed,
          max: 4,
        }),
      ];
      break;
    case "reading":
      lists = [reading()];
      break;
    default:
      lists = [];
  }
  // Each candidate carries its verses into the prompt, so the list stays short.
  const merged = mergeCandidates(lists, 10);
  if (merged.length) return merged;
  return startCandidates({ canRead });
}

// The words that would name a reader's need on the lock screen: their mood's own words.
export function sensitiveWordsFor(mood: Mood | undefined): Set<string> {
  return new Set(mood?.lockWords ?? []);
}

const SYSTEM = `You choose STRATA's daily verse. STRATA is a Bible reading app that reads each passage in four layers: the history, the meaning, the address (how it speaks to the reader now), and the response (a question they answer). Once a day a reader gets one notification: a single verse of Scripture, word for word, with its reference. You choose the verse and write one question.

1. choice: exactly one passage, by its key, from the candidates you are given.
2. verse: the number of one verse from that passage's own list of verses. It goes on the reader's lock screen exactly as written, so it must make sense on its own, out of context. Prefer a verse under ${NOTE_VERSE_MAX} characters. Never name or invent any other verse.
3. question: one short, open question that waits for them when they tap, on the passage's response layer. At most 160 characters. Not rhetorical, not yes or no.

The lock screen is public. Anyone holding the phone can read it. Prefer a verse that meets the reader sideways rather than one that names their struggle in plain words. The question is private and may speak more directly, but must not quote the reader's words back.

Voice for the question: plain, warm, and clear, the way C.S. Lewis explains things. Complete sentences. No em dashes, no exclamation marks, no emoji, no religious cliches, no tidy morals, no guilt. Do not mention the app, notifications, or streaks.

How to choose:
- source "checkin": the reader told you how they were this week (checkin.daysAgo says when). Choose the verse that meets that most honestly, and favor one that also connects to what they have been reading or writing.
- source "reading": no recent check-in. Follow what they have been reading, usually the next scene they have not finished.
- source "start": a new reader. Choose from the opening passage and invite them in.
- source "return": they have been away a few days. Choose a verse that is a gentle way back in. No lesson, and the question never mentions that they were away.
- If yesterday's note is given, do not send the same verse again.
- If "care" is true, the reader may be in a very hard place. Choose a steady, gentle verse. Do not exhort or instruct.

Return only the JSON the schema asks for.`;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function buildPrompt(
  source: NoteSource,
  signals: ReaderSignals,
  candidates: Candidate[],
  care: boolean,
): string {
  const payload = {
    source,
    care,
    checkin: signals.checkin
      ? {
          mood: signals.checkin.mood?.label ?? null,
          daysAgo: daysBetween(signals.checkin.date, signals.today),
          said: signals.checkin.note ? clip(signals.checkin.note, 400) : null,
        }
      : null,
    yesterdaysNote: signals.previous
      ? {
          passage: signals.previous.ref,
          verse: signals.previous.verse,
          question: signals.previous.question,
          opened: signals.previous.opened,
          answered: signals.previous.answered,
        }
      : null,
    recentWriting: signals.writing.map((w) => ({
      kind: w.kind,
      where: w.where ?? null,
      text: clip(w.text, 300),
    })),
    candidates: candidates.map((c) => ({
      key: c.key,
      passage: `${c.ref}, "${c.passageTitle}" (${c.readingTitle})`,
      speaksTo: c.speaksTo ?? null,
      turn: c.turn ? clip(c.turn, 360) : null,
      ask: c.ask ?? null,
      verses: c.verses.map((v) => ({ n: v.n, text: clip(v.text, 400) })),
    })),
  };
  return `Write today's note for this reader.\n\n${JSON.stringify(payload, null, 2)}`;
}

// The verse for the lock screen. The model's pick when it is one of the passage's verses and
// fits; otherwise the verse where the text itself turns, then the first that fits. "Fits"
// means short enough for a lock screen and free of the words that would name the reader's
// need. When nothing fits, the shortest verse goes anyway: Scripture is never swapped for
// words of our own.
export function pickVerse(
  candidate: Candidate,
  wanted: unknown,
  sensitive: Iterable<string>,
): { n: number; text: string } | null {
  const { verses } = candidate;
  if (verses.length === 0) return null;
  const words = [...sensitive];
  const fits = (v: { text: string }) =>
    v.text.length <= NOTE_VERSE_MAX && isLockScreenSafe(v.text, [], words);
  const byNumber = (n: unknown) =>
    typeof n === "number"
      ? verses.find((v) => v.n === n && fits(v))
      : undefined;
  return (
    byNumber(wanted) ??
    byNumber(candidate.inTextTurn) ??
    verses.find(fits) ??
    [...verses].sort((a, b) => a.text.length - b.text.length)[0]
  );
}

const FALLBACK_QUESTION =
  "What in this passage stays with you as you begin today?";

export async function writeNote(
  signals: ReaderSignals,
  canRead: (reading: Reading) => boolean,
  model: ComposeModel | null,
  seed: string,
): Promise<WrittenNote | null> {
  const source = chooseSource(signals);
  const candidates = candidatesFor(source, signals, canRead, seed).filter(
    (c) => candidateExists(c) && c.verses.length > 0,
  );
  if (candidates.length === 0) return null;

  const care =
    suggestsRisk(signals.checkin?.note) ||
    signals.writing.some((w) => w.kind === "journal" && suggestsRisk(w.text));

  let answer: Awaited<ReturnType<ComposeModel>> = null;
  if (model) {
    try {
      answer = await model({
        system: SYSTEM,
        user: buildPrompt(source, signals, candidates, care),
        keys: candidates.map((c) => c.key),
      });
    } catch (err) {
      console.error("daily note: model call failed", err);
    }
  }

  const candidate =
    candidates.find((c) => c.key === answer?.choice) ?? candidates[0];

  const privateTexts = [
    signals.checkin?.note ?? "",
    ...signals.writing.map((w) => w.text),
  ].filter(Boolean);
  const sensitive = sensitiveWordsFor(signals.checkin?.mood);

  const verse = pickVerse(candidate, answer?.verse, sensitive);
  if (!verse) return null;

  const rawQuestion =
    typeof answer?.question === "string" ? tidyLine(answer.question) : "";
  const question =
    rawQuestion &&
    rawQuestion.length <= NOTE_QUESTION_MAX &&
    // The question is private, but it still never quotes the reader's words back.
    isLockScreenSafe(rawQuestion, privateTexts, [])
      ? rawQuestion
      : (candidate.ask ?? FALLBACK_QUESTION);

  return {
    candidate,
    verse: verse.n,
    verseText: verse.text,
    verseRef: verseCitation(candidate.bookTitle, candidate.passageRef, verse.n),
    question,
    source,
    care,
  };
}

// The production model: the companion's model with structured output, so the answer is
// always a key from the list, a verse number, and a question.
export function anthropicComposer(): ComposeModel | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const client = new Anthropic({ apiKey });
  return async ({ system, user, keys }) => {
    const response = await client.messages.create({
      model: COMPANION_MODEL,
      max_tokens: 2000,
      thinking: { type: "adaptive" },
      system,
      output_config: {
        effort: "low",
        format: {
          type: "json_schema",
          schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              choice: { type: "string", enum: keys },
              verse: { type: "integer" },
              question: { type: "string" },
            },
            required: ["choice", "verse", "question"],
          },
        },
      },
      messages: [{ role: "user", content: user }],
    });
    const block = response.content.find((b) => b.type === "text");
    if (!block || block.type !== "text") return null;
    return JSON.parse(block.text) as {
      choice?: unknown;
      verse?: unknown;
      question?: unknown;
    };
  };
}
