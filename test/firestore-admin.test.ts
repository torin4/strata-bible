import { fromFields, toFields } from "@/lib/firestore-admin";
import { describe, expect, it } from "vitest";

describe("Firestore REST codec", () => {
  it("round-trips the shapes the daily note stores", () => {
    const at = new Date("2026-12-02T22:30:00.000Z");
    const data = {
      enabled: true,
      sendAt: "07:30",
      sceneIndex: 2,
      ratio: 0.5,
      none: null,
      createdAt: at,
      subscriptions: [{ endpoint: "https://e", p256dh: "k", auth: "a" }],
    };
    const fields = toFields(data);
    expect(fields.sceneIndex).toEqual({ integerValue: "2" });
    expect(fields.ratio).toEqual({ doubleValue: 0.5 });
    expect(fields.createdAt).toEqual({ timestampValue: at.toISOString() });
    expect(fromFields(fields)).toEqual(data);
  });

  it("drops undefined fields rather than writing them", () => {
    expect(toFields({ a: "x", b: undefined })).toEqual({
      a: { stringValue: "x" },
    });
  });
});
