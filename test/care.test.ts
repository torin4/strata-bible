import { CRISIS_LINES, suggestsRisk } from "@/lib/care";
import { describe, expect, it } from "vitest";

describe("care", () => {
  it("notices words that suggest a reader may be in danger", () => {
    for (const text of [
      "I want to die",
      "i don’t want to be here anymore",
      "I keep thinking about suicide",
      "thinking about hurting myself again",
      "everyone would be better off without me",
      "I'm not safe at home",
      "he hits me when he drinks",
    ]) {
      expect(suggestsRisk(text), text).toBe(true);
    }
  });

  it("leaves ordinary hard days alone", () => {
    for (const text of [
      "tired of waiting on this job",
      "I miss my mom",
      "my deadline is killing me",
      "anxious about tomorrow",
      "",
    ]) {
      expect(suggestsRisk(text), text).toBe(false);
    }
  });

  it("always offers a line for anywhere", () => {
    expect(CRISIS_LINES.some((line) => line.where === "Anywhere else")).toBe(
      true,
    );
    for (const line of CRISIS_LINES) {
      expect(line.tel || line.url, line.name).toBeTruthy();
    }
  });
});
