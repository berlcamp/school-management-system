import { describe, expect, it } from "vitest";
import {
  QueuedScore,
  groupByRecord,
  isNetworkError,
  overlayQueued,
  scoreKey,
} from "../scoreQueue";

const entry = (over: Partial<QueuedScore>): QueuedScore => ({
  key: "",
  ownerId: "u1",
  recordId: "10",
  itemId: "100",
  studentId: "1",
  rawScore: 5,
  itemLabel: "Quiz 1",
  queuedAt: 1,
  ...over,
});

describe("isNetworkError", () => {
  it("treats supabase-js fetch failures as network errors", () => {
    for (const message of [
      "TypeError: Failed to fetch",
      "TypeError: NetworkError when attempting to fetch resource.",
      "TypeError: Load failed",
      "TypeError: fetch failed",
      "AbortError: The operation was aborted.",
    ]) {
      expect(isNetworkError({ code: "", message }, true)).toBe(true);
    }
  });

  it("never retries something the database refused", () => {
    expect(isNetworkError({ code: "23514", message: "Score exceeds HPS" }, true)).toBe(false);
    expect(isNetworkError({ code: "42501", message: "permission denied" }, true)).toBe(false);
    expect(isNetworkError({ code: "", message: "JWT expired" }, true)).toBe(false);
  });

  it("treats any error as network while the browser reports offline", () => {
    expect(isNetworkError({ code: "", message: "anything" }, false)).toBe(true);
  });

  it("is false without an error", () => {
    expect(isNetworkError(null, false)).toBe(false);
  });
});

describe("overlayQueued", () => {
  it("shows queued values for this record only, without mutating the input", () => {
    const db = { "1": { "100": 3, "101": 4 }, "2": { "100": null } };
    const out = overlayQueued(
      db,
      [
        entry({ studentId: "1", itemId: "100", rawScore: 9 }),
        entry({ studentId: "2", itemId: "100", rawScore: null, recordId: "10" }),
        entry({ studentId: "3", itemId: "100", rawScore: 7 }),
        entry({ studentId: "1", itemId: "101", rawScore: 1, recordId: "99" }),
      ],
      "10"
    );
    expect(out).toEqual({
      "1": { "100": 9, "101": 4 },
      "2": { "100": null },
      "3": { "100": 7 },
    });
    expect(db["1"]["100"]).toBe(3);
  });
});

describe("groupByRecord", () => {
  it("groups by record, oldest first", () => {
    const groups = groupByRecord([
      entry({ recordId: "A", queuedAt: 3, itemId: "3" }),
      entry({ recordId: "B", queuedAt: 2, itemId: "2" }),
      entry({ recordId: "A", queuedAt: 1, itemId: "1" }),
    ]);
    expect([...groups.keys()]).toEqual(["A", "B"]);
    expect(groups.get("A")!.map((e) => e.itemId)).toEqual(["1", "3"]);
  });
});

describe("scoreKey", () => {
  it("separates users on the same device", () => {
    expect(scoreKey("u1", "100", "1")).not.toBe(scoreKey("u2", "100", "1"));
  });
});
