import { THEMES } from "@/content/themes";
import {
  MOODS,
  addDays,
  buildAtMinutes,
  checkinDue,
  daysBetween,
  displayRef,
  isLockScreenSafe,
  isValidTimeZone,
  localDate,
  localMinutes,
  noteHref,
  notificationPayload,
  parseSendAt,
  tidyLine,
  verseCitation,
} from "@/lib/daily";
import { describe, expect, it } from "vitest";

describe("daily note dates", () => {
  it("uses the reader's own calendar day and clock", () => {
    const at = new Date("2026-12-02T16:00:00Z");
    expect(localDate("Asia/Tokyo", at)).toBe("2026-12-03");
    expect(localMinutes("Asia/Tokyo", at)).toBe(60);
    expect(localDate("America/Los_Angeles", at)).toBe("2026-12-02");
    expect(localMinutes("America/Los_Angeles", at)).toBe(8 * 60);
  });

  it("does date arithmetic across month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(daysBetween("2026-12-29", "2027-01-02")).toBe(4);
  });

  it("validates send times and time zones", () => {
    expect(parseSendAt("07:30")).toBe(450);
    expect(parseSendAt("23:59")).toBe(1439);
    expect(parseSendAt("24:00")).toBeNull();
    expect(parseSendAt("7:30")).toBeNull();
    expect(isValidTimeZone("Asia/Tokyo")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
  });

  it("writes before an early send time", () => {
    expect(buildAtMinutes(parseSendAt("07:30") ?? 0)).toBe(180);
    expect(buildAtMinutes(parseSendAt("02:00") ?? 0)).toBe(90);
    expect(buildAtMinutes(parseSendAt("00:10") ?? 0)).toBe(0);
  });
});

describe("daily note moods", () => {
  it("map only to themes the find index knows", () => {
    const known = new Set(THEMES.map((t) => t.key));
    for (const mood of MOODS) {
      for (const theme of mood.themes) {
        expect(known.has(theme), `${mood.key}: ${theme}`).toBe(true);
      }
    }
  });
});

describe("the notification", () => {
  it("opens the note's scene with the note's date", () => {
    expect(
      noteHref({
        bookId: "genesis",
        readingId: "gen-32",
        sceneIndex: 2,
        date: "2026-12-03",
      }),
    ).toBe("/read/genesis/gen-32?s=2&daily=2026-12-03");
    expect(
      noteHref({
        bookId: "psalms",
        readingId: "ps-13",
        sceneIndex: 0,
        date: "2026-12-03",
      }),
    ).toBe("/read/psalms/ps-13?daily=2026-12-03");
  });

  it("carries the title, the line, and the reference under it", () => {
    const payload = notificationPayload({
      line: "Hagar named the God who saw her.",
      ref: "Genesis 16:7–14",
      bookId: "genesis",
      readingId: "gen-16",
      sceneIndex: 1,
      date: "2026-12-03",
    });
    expect(payload.title).toBe("STRATA");
    expect(payload.body).toBe(
      "Hagar named the God who saw her.\nGenesis 16:7–14",
    );
  });

  it("names the book only when the passage ref does not", () => {
    expect(displayRef("Genesis", "32:22–32")).toBe("Genesis 32:22–32");
    expect(displayRef("Psalms", "Psalm 13")).toBe("Psalm 13");
  });
});

describe("lock-screen privacy", () => {
  it("rejects a line that names the need", () => {
    expect(isLockScreenSafe("You are anxious today.", [], ["anxious"])).toBe(
      false,
    );
  });

  it("rejects a line that echoes what the reader wrote", () => {
    expect(
      isLockScreenSafe(
        "Even when my sister will not call back, God stays.",
        ["my sister will not call back and it hurts"],
        [],
      ),
    ).toBe(false);
  });

  it("accepts a line that speaks through the passage", () => {
    expect(
      isLockScreenSafe(
        "God found Hagar in the desert, where no one else came looking.",
        ["I feel so alone at work"],
        ["lonely", "alone"],
      ),
    ).toBe(true);
  });

  it("tidies model text into one plain line", () => {
    expect(tidyLine('"Jacob wrestled — and was blessed."\n')).toBe(
      "Jacob wrestled, and was blessed.",
    );
  });
});

describe("weekly check-in", () => {
  it("asks again only after a week without a check-in or a skip", () => {
    expect(checkinDue("2026-12-07", null, null)).toBe(true);
    expect(checkinDue("2026-12-07", "2026-12-01", null)).toBe(false);
    expect(checkinDue("2026-12-07", "2026-11-30", null)).toBe(true);
    expect(checkinDue("2026-12-07", "2026-11-20", "2026-12-05")).toBe(false);
    expect(checkinDue("2026-12-07", "2026-11-20", "2026-11-30")).toBe(true);
  });
});

describe("verse citations", () => {
  it("cites one verse of a passage", () => {
    expect(verseCitation("Genesis", "15:1–6", 6)).toBe("Genesis 15:6");
    expect(verseCitation("Psalms", "Psalm 13", 5)).toBe("Psalm 13:5");
    expect(verseCitation("Exodus", "Exodus 4 (selected)", 2)).toBe(
      "Exodus 4:2",
    );
    expect(verseCitation("Romans", "Romans 7:14–25", 19)).toBe("Romans 7:19");
    expect(verseCitation("1 Kings", "1 Kings 3:5–14", 9)).toBe("1 Kings 3:9");
  });

  it("keeps the passage reference when it crosses chapters", () => {
    expect(verseCitation("Genesis", "1:1–2:3", 2)).toBe("Genesis 1:1–2:3");
  });
});
