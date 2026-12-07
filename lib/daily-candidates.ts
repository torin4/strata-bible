import { BOOKS, type BookEntry } from "@/content";
import { READING_THEMES, type ThemeKey } from "@/content/themes";
import { findReadingAnywhere, getAdjacent } from "@/lib/content";
import { displayRef } from "@/lib/daily";
import type { Passage, Reading } from "@/lib/types";

// The passages a daily note may point to. Every candidate is an authored passage in the
// app, resolved from content by id, so a note can never cite a verse that does not exist
// and a tap always lands on a real scene. The model only ever chooses among these.

export interface Candidate {
  key: string; // a short id the model answers with: "c1", "c2", ...
  bookId: string;
  readingId: string;
  readingTitle: string;
  span: string;
  passageRef: string;
  passageTitle: string;
  sceneIndex: number;
  ref: string; // display reference, e.g. "Psalm 13"
  bookTitle: string;
  // The passage's own verses, BSB text, that a note may put on the lock screen. Context
  // verses the sitting omits are left out.
  verses: { n: number; text: string }[];
  inTextTurn?: number;
  speaksTo?: string;
  turn?: string;
  ask?: string;
  themes: ThemeKey[];
}

type CanRead = (reading: Reading) => boolean;

function published(): BookEntry[] {
  return BOOKS.filter((book) => book.published);
}

function toCandidate(
  book: BookEntry,
  reading: Reading,
  passage: Passage,
  sceneIndex: number,
): Omit<Candidate, "key"> {
  const theme = READING_THEMES[reading.id];
  return {
    bookId: book.id,
    readingId: reading.id,
    readingTitle: reading.title,
    span: reading.span,
    passageRef: passage.ref,
    passageTitle: passage.title,
    sceneIndex,
    ref: displayRef(book.title, passage.ref),
    bookTitle: book.title,
    verses: (passage.verses ?? passage.statutes ?? passage.sayings ?? [])
      .filter((v) => !v.omitted && v.text.trim())
      .map((v) => ({
        n: v.n,
        text: v.text
          .replace(/<[^>]*>/g, "")
          .replace(/\s+/g, " ")
          .trim(),
      })),
    inTextTurn: passage.inTextTurn,
    speaksTo: theme?.speaksTo,
    turn: passage.addr?.text,
    ask: passage.ask,
    themes: theme?.themes ?? [],
  };
}

// The scenes of a reading worth sending a reader to: ones with a turn or an ask (a response
// layer to land on), falling back to the first scene.
function scenesOf(reading: Reading, limit: number): number[] {
  const withResponse = reading.passages
    .map((p, i) => (p.ask || p.addr ? i : -1))
    .filter((i) => i >= 0);
  return (withResponse.length ? withResponse : [0]).slice(0, limit);
}

// A small deterministic PRNG, so the same reader on the same day gets the same shuffle (a
// retried run picks the same note) while different days vary.
function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return ((h >>> 0) % 1_000_000) / 1_000_000;
  };
}

function finalize(list: Omit<Candidate, "key">[], max: number): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const c of list) {
    const id = `${c.readingId}|${c.passageRef}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ ...c, key: `c${out.length + 1}` });
    if (out.length >= max) break;
  }
  return out;
}

// Sittings that speak to the reader's need: authored readings whose find-index themes meet
// the mood's themes, strongest overlap first, recently sent readings held back.
export function themedCandidates(
  themes: ThemeKey[],
  options: {
    canRead: CanRead;
    recentReadingIds: Set<string>;
    seed: string;
    max?: number;
  },
): Candidate[] {
  if (themes.length === 0) return [];
  const want = new Set(themes);
  const random = seeded(options.seed);
  const scored: { score: number; tie: number; c: Omit<Candidate, "key"> }[] =
    [];
  for (const book of published()) {
    for (const reading of book.readings) {
      const tags = READING_THEMES[reading.id]?.themes ?? [];
      const overlap = tags.filter((t) => want.has(t)).length;
      if (overlap === 0 || !options.canRead(reading)) continue;
      const recent = options.recentReadingIds.has(reading.id);
      const tie = random();
      for (const scene of scenesOf(reading, 2)) {
        scored.push({
          score: overlap - (recent ? 10 : 0),
          tie,
          c: toCandidate(book, reading, reading.passages[scene], scene),
        });
      }
    }
  }
  scored.sort((a, b) => b.score - a.score || a.tie - b.tie);
  return finalize(
    scored.map((s) => s.c),
    options.max ?? 12,
  );
}

// Where the reader already is: the rest of the reading they left off in, then the next
// reading in that book. Used when there is no check-in, and alongside one so the note can
// tie their need to what they are reading.
export function readingCandidates(
  lastRead: { readingId: string; scene: number } | null,
  options: { canRead: CanRead; max?: number },
): Candidate[] {
  const list: Omit<Candidate, "key">[] = [];
  const found = lastRead ? findReadingAnywhere(lastRead.readingId) : undefined;
  if (found?.book.published) {
    const { book, reading } = found;
    if (options.canRead(reading)) {
      const from = Math.min(
        Math.max(lastRead?.scene ?? 0, 0),
        reading.passages.length - 1,
      );
      for (let i = from; i < reading.passages.length; i++) {
        list.push(toCandidate(book, reading, reading.passages[i], i));
      }
    }
    const { next } = getAdjacent(book.id, reading.id);
    if (next && options.canRead(next)) {
      for (const scene of scenesOf(next, 2)) {
        list.push(toCandidate(book, next, next.passages[scene], scene));
      }
    }
  }
  return finalize(list, options.max ?? 6);
}

// A reader with no history: the opening of the app's first book, which is always free.
export function startCandidates(options: {
  canRead: CanRead;
  max?: number;
}): Candidate[] {
  const list: Omit<Candidate, "key">[] = [];
  for (const book of published()) {
    for (const reading of book.readings.slice(0, 2)) {
      if (!options.canRead(reading)) continue;
      for (const scene of scenesOf(reading, 2)) {
        list.push(toCandidate(book, reading, reading.passages[scene], scene));
      }
    }
    if (list.length) break;
  }
  return finalize(list, options.max ?? 4);
}

// Re-key a merged list so keys stay unique and in order.
export function mergeCandidates(
  lists: Candidate[][],
  max: number,
): Candidate[] {
  return finalize(
    lists.flat().map(({ key: _key, ...rest }) => rest),
    max,
  );
}

// Confirm a candidate still names a real passage at its scene. The final guard before a
// note is stored: the reference must resolve in the app's own content.
export function candidateExists(c: {
  readingId: string;
  passageRef: string;
  sceneIndex: number;
}): boolean {
  const found = findReadingAnywhere(c.readingId);
  const passage = found?.reading.passages[c.sceneIndex];
  return Boolean(passage && passage.ref === c.passageRef);
}
