import { isFreeReading } from "@/lib/access";
import { findReadingAnywhere } from "@/lib/content";
import { moodFor } from "@/lib/daily";
import {
  candidateExists,
  readingCandidates,
  startCandidates,
  themedCandidates,
} from "@/lib/daily-candidates";
import {
  type ComposeModel,
  type ReaderSignals,
  chooseSource,
  pickVerse,
  writeNote,
} from "@/lib/daily-writer";
import { describe, expect, it } from "vitest";

const base: ReaderSignals = {
  today: "2026-12-03",
  checkin: null,
  lastRead: null,
  writing: [],
  previous: null,
  recentReadingIds: new Set(),
  daysAway: 0,
  hasHistory: false,
};
const all = () => true;

describe("choosing where the note comes from", () => {
  it("follows a long absence, then a check-in, then the reading, then the start", () => {
    const anxious = moodFor("anxious");
    expect(
      chooseSource({
        ...base,
        checkin: { date: "2026-11-30", mood: anxious },
        daysAway: 3,
        hasHistory: true,
      }),
    ).toBe("return");
    expect(
      chooseSource({
        ...base,
        checkin: { date: "2026-11-30", mood: anxious },
        daysAway: 1,
        hasHistory: true,
      }),
    ).toBe("checkin");
    expect(
      chooseSource({
        ...base,
        lastRead: { readingId: "gen-15", scene: 0 },
        daysAway: 3,
        hasHistory: true,
      }),
    ).toBe("return");
    expect(
      chooseSource({
        ...base,
        lastRead: { readingId: "gen-15", scene: 0 },
        daysAway: 2,
        hasHistory: true,
      }),
    ).toBe("reading");
    expect(chooseSource(base)).toBe("start");
  });
});

describe("candidates", () => {
  it("are all real passages in the app", () => {
    const lists = [
      themedCandidates(["grief", "fear"], {
        canRead: all,
        recentReadingIds: new Set(),
        seed: "x",
      }),
      readingCandidates({ readingId: "gen-15", scene: 0 }, { canRead: all }),
      startCandidates({ canRead: all }),
    ];
    for (const list of lists) {
      expect(list.length).toBeGreaterThan(0);
      for (const c of list) expect(candidateExists(c), c.ref).toBe(true);
    }
  });

  it("only offer what the reader can open", () => {
    const list = themedCandidates(["grief", "fear", "waiting", "doubt"], {
      canRead: isFreeReading,
      recentReadingIds: new Set(),
      seed: "x",
    });
    for (const c of list) {
      expect(c.bookId).toBe("genesis");
    }
  });

  it("hold back readings sent recently", () => {
    const first = themedCandidates(["grief"], {
      canRead: all,
      recentReadingIds: new Set(),
      seed: "x",
    })[0];
    const next = themedCandidates(["grief"], {
      canRead: all,
      recentReadingIds: new Set([first.readingId]),
      seed: "x",
    })[0];
    expect(next.readingId).not.toBe(first.readingId);
  });

  it("continue from where the reader left off", () => {
    const list = readingCandidates(
      { readingId: "gen-15", scene: 0 },
      { canRead: all },
    );
    expect(list[0].readingId).toBe("gen-15");
  });
});

// The verse text a passage really holds in the app's content, BSB, with markup and line
// breaks flattened the same way the writer does.
function contentVerse(readingId: string, scene: number, n: number): string {
  const passage = findReadingAnywhere(readingId)?.reading.passages[scene];
  const v = [
    ...(passage?.verses ?? []),
    ...(passage?.statutes ?? []),
    ...(passage?.sayings ?? []),
  ].find((x) => x.n === n);
  return (v?.text ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

describe("writing the note", () => {
  const stub = (answer: {
    choice?: string;
    verse?: number;
    question?: string;
  }) => (async () => answer) as ComposeModel;
  const reading = {
    ...base,
    lastRead: { readingId: "gen-15", scene: 0 },
    hasHistory: true,
  };

  it("sends the verse the model chose, word for word from the BSB", async () => {
    const note = await writeNote(
      reading,
      all,
      stub({
        choice: "c1",
        verse: 6,
        question: "What promise are you still waiting to see?",
      }),
      "seed",
    );
    expect(note?.candidate.readingId).toBe("gen-15");
    expect(note?.verse).toBe(6);
    expect(note?.verseText).toBe(
      contentVerse("gen-15", note?.candidate.sceneIndex ?? 0, 6),
    );
    expect(note?.verseRef).toBe("Genesis 15:6");
    expect(note?.question).toBe("What promise are you still waiting to see?");
    expect(note?.care).toBe(false);
  });

  it("never trusts a passage or verse the model made up", async () => {
    const note = await writeNote(
      reading,
      all,
      stub({ choice: "John 3:16", verse: 999, question: "A question?" }),
      "seed",
    );
    expect(note && candidateExists(note.candidate)).toBe(true);
    expect(
      note?.candidate.verses.some(
        (v) => v.n === note.verse && v.text === note.verseText,
      ),
    ).toBe(true);
  });

  it("prefers a verse that does not name the reader's need", () => {
    const candidate = readingCandidates(
      { readingId: "gen-15", scene: 0 },
      { canRead: all },
    )[0];
    const first = candidate.verses[0];
    const word = first.text.split(/[^A-Za-z]+/).find((w) => w.length > 3);
    const picked = pickVerse(candidate, first.n, [word?.toLowerCase() ?? ""]);
    expect(picked?.text.toLowerCase()).not.toMatch(
      new RegExp(`\\b${word?.toLowerCase()}\\b`),
    );
  });

  it("flags care when the check-in suggests danger", async () => {
    const note = await writeNote(
      {
        ...base,
        checkin: {
          date: "2026-12-02",
          mood: moodFor("grieving"),
          note: "I don't want to be here anymore",
        },
        hasHistory: true,
      },
      all,
      null,
      "seed",
    );
    expect(note?.care).toBe(true);
  });

  it("still sends a real verse with no model", async () => {
    const note = await writeNote(base, all, null, "seed");
    expect(note?.verseText).toBeTruthy();
    expect(note?.verseText).toBe(
      contentVerse(
        note?.candidate.readingId ?? "",
        note?.candidate.sceneIndex ?? 0,
        note?.verse ?? -1,
      ),
    );
    expect(note?.question).toBeTruthy();
    expect(note && candidateExists(note.candidate)).toBe(true);
  });
});
