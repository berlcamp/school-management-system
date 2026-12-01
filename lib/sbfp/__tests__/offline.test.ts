import { describe, expect, it } from "vitest";
import type { QueuedUpsert } from "@/lib/offline/upsertQueue";
import { isBlankMeasurement } from "@/lib/sbfp/queries";
import {
  feedingQueueEntries,
  logQueueEntry,
  measurementQueueEntries,
  queuedFeedingCells,
  queuedMeasurements,
} from "../offline";

const asQueued = (e: ReturnType<typeof feedingQueueEntries>[number], at = 1): QueuedUpsert => ({
  ...e,
  key: `u:${e.table}:${e.rowKey}`,
  ownerId: "u",
  queuedAt: at,
});

describe("feeding codes", () => {
  it("writes a code and deletes a cleared cell, keyed by beneficiary and date", () => {
    const [write, clear] = feedingQueueEntries(
      "9",
      [
        { beneficiaryId: "4", date: "2026-11-02", code: "H" },
        { beneficiaryId: "5", date: "2026-11-02", code: "" },
      ],
      "77",
    );
    expect(write).toMatchObject({
      op: "upsert",
      onConflict: "beneficiary_id,feeding_date",
      scope: "9",
      rowKey: "4:2026-11-02",
      row: { beneficiary_id: 4, feeding_date: "2026-11-02", code: "H", recorded_by: 77 },
    });
    expect(clear).toMatchObject({
      op: "delete",
      row: { beneficiary_id: 5, feeding_date: "2026-11-02" },
    });
    expect(Object.keys(clear.row)).toEqual(["beneficiary_id", "feeding_date"]);
  });

  it("lays queued codes back over the grid, for these beneficiaries only", () => {
    const entries = feedingQueueEntries(
      "9",
      [
        { beneficiaryId: "4", date: "2026-11-02", code: "A" },
        { beneficiaryId: "5", date: "2026-11-03", code: "" },
        { beneficiaryId: "6", date: "2026-11-03", code: "H" },
      ],
      null,
    ).map((e) => asQueued(e));
    expect(Object.fromEntries(queuedFeedingCells(entries, ["4", "5"]))).toEqual({
      "4|2026-11-02": "A",
      "5|2026-11-03": "",
    });
  });
});

describe("weighings", () => {
  const input = (over: object = {}) => ({
    beneficiary_id: "4",
    period: "baseline" as const,
    measured_at: "2026-07-01",
    weight_kg: 20.5,
    height_cm: 110,
    nutritional_status: null,
    height_for_age: null,
    remarks: "  ok  ",
    ...over,
  });

  it("upserts a weighing and deletes a blank one", () => {
    const [w, blank] = measurementQueueEntries(
      "9",
      [input(), input({ beneficiary_id: "5", measured_at: null, weight_kg: null, height_cm: null, remarks: "" })],
      isBlankMeasurement,
      "77",
    );
    expect(w).toMatchObject({
      op: "upsert",
      onConflict: "beneficiary_id,period",
      rowKey: "4:baseline",
      row: { beneficiary_id: 4, period: "baseline", weight_kg: 20.5, remarks: "ok", recorded_by: 77 },
    });
    expect(blank).toMatchObject({ op: "delete", row: { beneficiary_id: 5, period: "baseline" } });
  });

  it("reads queued weighings back, null for a deleted one", () => {
    const queued = measurementQueueEntries(
      "9",
      [input(), input({ beneficiary_id: "5", weight_kg: null, height_cm: null, measured_at: null, remarks: "" })],
      isBlankMeasurement,
      null,
    ).map((e) => asQueued(e));
    const out = queuedMeasurements(queued, ["4", "5"]);
    expect(out.get("baseline:4")).toMatchObject({ weight_kg: 20.5, height_cm: 110, remarks: "ok" });
    expect(out.get("baseline:5")).toBeNull();
  });
});

describe("monitoring entries", () => {
  it("is insert-if-absent on its device-made client_ref", () => {
    const e = logQueueEntry("sms_sbfp_kitchen_logs", "9", { program_id: 9, client_ref: "abc" }, "abc", "Kitchen entry");
    expect(e).toMatchObject({
      op: "upsert",
      onConflict: "client_ref",
      ignoreDuplicates: true,
      rowKey: "abc",
      scope: "9",
    });
  });
});
