import { describe, expect, it } from "vitest";
import { QueuedUpsert, chunk, groupUpserts, upsertKey } from "../upsertQueue";

const entry = (over: Partial<QueuedUpsert>): QueuedUpsert => ({
  key: "",
  ownerId: "u1",
  table: "sms_attendance",
  onConflict: "student_id,section_id,date",
  scope: "70",
  rowKey: "70:1:2026-11-02",
  row: {},
  label: "",
  queuedAt: 1,
  ...over,
});

describe("groupUpserts", () => {
  it("groups by table, conflict key and scope, oldest first", () => {
    const groups = groupUpserts([
      entry({ scope: "70", queuedAt: 3, rowKey: "c" }),
      entry({ scope: "71", queuedAt: 2, rowKey: "b" }),
      entry({ scope: "70", queuedAt: 1, rowKey: "a" }),
      entry({ table: "sms_other", scope: "70", queuedAt: 4, rowKey: "d" }),
    ]);
    expect(groups.map((g) => g.map((e) => e.rowKey))).toEqual([["a", "c"], ["b"], ["d"]]);
  });
});

describe("chunk", () => {
  it("splits into batches of the given size", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 2)).toEqual([]);
  });
});

describe("upsertKey", () => {
  it("separates users and tables on the same device", () => {
    expect(upsertKey("u1", "t", "r")).not.toBe(upsertKey("u2", "t", "r"));
    expect(upsertKey("u1", "t", "r")).not.toBe(upsertKey("u1", "t2", "r"));
  });
});
