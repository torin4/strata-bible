import { isFreeReading } from "@/lib/access";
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
  it("follows a check-in, then a long absence, then the reading, then the start", () => {
    const anxious = moodFor("anxious");
    expect(
      chooseSource({
        ...base,
        checkin: { date: "2026-12-02", mood: anxious },
        daysAway: 5,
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

describe("writing the note", () => {
  const stub = (answer: {
    choice?: string;
    line?: string;
    question?: string;
  }) => (async () => answer) as ComposeModel;

  it("uses the model's passage, line, and question when they pass the checks", async () => {
    const note = await writeNote(
      {
        ...base,
        lastRead: { readingId: "gen-15", scene: 0 },
        hasHistory: true,
      },
      all,
      stub({
        choice: "c1",
        line: "God took Abram outside and told him to count the stars.",
        question: "What promise are you still waiting to see?",
      }),
      "seed",
    );
    expect(note?.candidate.readingId).toBe("gen-15");
    expect(note?.line).toBe(
      "God took Abram outside and told him to count the stars.",
    );
    expect(note?.question).toBe("What promise are you still waiting to see?");
    expect(note?.care).toBe(false);
  });

  it("never trusts a passage the model made up", async () => {
    const note = await writeNote(
      {
        ...base,
        lastRead: { readingId: "gen-15", scene: 0 },
        hasHistory: true,
      },
      all,
      stub({ choice: "John 3:16", line: "A line.", question: "A question?" }),
      "seed",
    );
    expect(note && candidateExists(note.candidate)).toBe(true);
  });

  it("keeps the reader's need and words off the lock screen", async () => {
    const note = await writeNote(
      {
        ...base,
        checkin: {
          date: "2026-12-02",
          mood: moodFor("anxious"),
          note: "the hospital results come back friday",
        },
        hasHistory: true,
      },
      all,
      stub({
        choice: "c1",
        line: "You are anxious about the hospital results come back friday.",
        question: "What would trust look like today?",
      }),
      "seed",
    );
    expect(note?.line).not.toMatch(/anxious|hospital/i);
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

  it("still writes a note with no model", async () => {
    const note = await writeNote(base, all, null, "seed");
    expect(note?.line).toBeTruthy();
    expect(note?.question).toBeTruthy();
    expect(note && candidateExists(note.candidate)).toBe(true);
  });
});
