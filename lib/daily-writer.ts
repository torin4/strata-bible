import { suggestsRisk } from "@/lib/care";
import { COMPANION_MODEL } from "@/lib/companion-server";
import {
  type Mood,
  NOTE_LINE_MAX,
  NOTE_QUESTION_MAX,
  type NoteSource,
  isLockScreenSafe,
  tidyLine,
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
// writes the one-line address that goes on their lock screen, plus the short question that
// waits on the passage's response layer. Pure apart from the model call, so the scheduler
// gathers the reader's signals and this decides; tests drive it with a stub model.

export interface ReaderSignals {
  today: string;
  checkin: { mood?: Mood; note?: string; date: string } | null;
  lastRead: { readingId: string; scene: number } | null;
  // Short excerpts of what they wrote recently: journal responses and verse notes. Private:
  // shown to the model for context only, never quoted on the lock screen.
  writing: { kind: "journal" | "note"; text: string; where?: string }[];
  // Yesterday's note, so today's can continue from it.
  previous: {
    ref: string;
    line: string;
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
  line: string;
  question: string;
  source: NoteSource;
  care: boolean;
}

export type ComposeModel = (input: {
  system: string;
  user: string;
  keys: string[];
}) => Promise<{ choice?: unknown; line?: unknown; question?: unknown } | null>;

// After this many days with no visit and no check-in, the note turns gentle: a way back in,
// not a lesson. Two full missed days (opened Monday, nothing Tuesday or Wednesday, note
// Thursday morning) is three days away.
export const RETURN_AFTER_DAYS = 3;

export function chooseSource(signals: ReaderSignals): NoteSource {
  if (signals.checkin) return "checkin";
  if (signals.hasHistory && signals.daysAway >= RETURN_AFTER_DAYS) {
    return "return";
  }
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
  const merged = mergeCandidates(lists, 14);
  if (merged.length) return merged;
  return startCandidates({ canRead });
}

// The words that would name a reader's need on the lock screen: their mood's own words.
export function sensitiveWordsFor(mood: Mood | undefined): Set<string> {
  return new Set(mood?.lockWords ?? []);
}

const SYSTEM = `You write STRATA's daily note. STRATA is a Bible reading app that reads each passage in four layers: the history, the meaning, the address (how it speaks to the reader now), and the response (a question they answer). Once a day a reader gets one notification. You choose the passage and write two things.

1. line: the address, one sentence on the reader's lock screen, in the second person, that turns them toward the chosen passage today. At most 110 characters.
2. question: one short, open question that waits for them when they tap, on the passage's response layer. At most 160 characters. Not rhetorical, not yes or no.

Choose exactly one passage, by its key, from the candidates you are given. Never name or invent any other verse.

The lock screen is public. Anyone holding the phone can read the line. So the line must never name what the reader is going through, their mood, a person in their life, or anything they wrote, and must never quote their words. Speak to it sideways, through the passage: "God speaks to Hagar in the desert, where no one else came looking." not "You feel lonely." The question is private and may speak more directly, but must not quote their words back either.

Voice: plain, warm, and clear, the way C.S. Lewis explains things. Complete sentences. Make a person the subject (God, a character in the passage, or you), never the text or an idea. No em dashes, no exclamation marks, no emoji, no religious cliches, no tidy morals, no guilt. Do not mention the app, notifications, or streaks.

How to choose:
- source "checkin": the reader told you how they were yesterday. Choose the passage that meets that most honestly, and favor one that also connects to what they have been reading or writing.
- source "reading": no check-in. Follow what they have been reading, usually the next scene they have not finished.
- source "start": a new reader. Choose the opening passage and invite them in.
- source "return": they have been away a few days. Make it light, a gentle way back in. No lesson, no catching up, and never mention that they were away.
- If yesterday's note is given, today's may continue from it, but do not repeat its passage.
- If "care" is true, the reader may be in a very hard place. Be especially gentle and steady. Do not exhort or instruct.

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
          said: signals.checkin.note ? clip(signals.checkin.note, 400) : null,
        }
      : null,
    yesterdaysNote: signals.previous
      ? {
          passage: signals.previous.ref,
          line: signals.previous.line,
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
    })),
  };
  return `Write today's note for this reader.\n\n${JSON.stringify(payload, null, 2)}`;
}

const FALLBACK_LINE: Record<NoteSource, string> = {
  checkin: "Here is a passage to carry into today.",
  reading: "Your next passage is ready when you are.",
  start: "Here is a place to begin.",
  return: "No catching up needed. Here is a quiet place to start again.",
};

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
    candidateExists,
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

  const rawLine = typeof answer?.line === "string" ? tidyLine(answer.line) : "";
  const line =
    rawLine &&
    rawLine.length <= NOTE_LINE_MAX &&
    isLockScreenSafe(rawLine, privateTexts, sensitive)
      ? rawLine
      : FALLBACK_LINE[source];

  const rawQuestion =
    typeof answer?.question === "string" ? tidyLine(answer.question) : "";
  const question =
    rawQuestion &&
    rawQuestion.length <= NOTE_QUESTION_MAX &&
    // The question is private, but it still never quotes the reader's words back.
    isLockScreenSafe(rawQuestion, privateTexts, [])
      ? rawQuestion
      : (candidate.ask ?? FALLBACK_QUESTION);

  return { candidate, line, question, source, care };
}

// The production model: the companion's model with structured output, so the answer is
// always a key from the list and two strings.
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
              line: { type: "string" },
              question: { type: "string" },
            },
            required: ["choice", "line", "question"],
          },
        },
      },
      messages: [{ role: "user", content: user }],
    });
    const block = response.content.find((b) => b.type === "text");
    if (!block || block.type !== "text") return null;
    return JSON.parse(block.text) as {
      choice?: unknown;
      line?: unknown;
      question?: unknown;
    };
  };
}
