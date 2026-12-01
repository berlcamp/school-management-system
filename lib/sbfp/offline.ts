/**
 * SBFP changes as offline queue entries (lib/offline/upsertQueue.ts), and the
 * queued ones laid back over what the server returned.
 *
 * Every entry is scoped to its programme, carries ids, dates and values only —
 * never a learner's name — and is keyed by the row it changes, so the last
 * change to a cell or a weighing wins.
 */

import type { NewUpsert, QueuedUpsert } from "@/lib/offline/upsertQueue";
import type { SbfpLogTable, SbfpMeasurementInput } from "@/lib/sbfp/queries";

export const FEEDING_TABLE = "sms_sbfp_feeding_records";
export const MEASUREMENT_TABLE = "sms_sbfp_measurements";

// Form 3 feeding codes --------------------------------------------------------

export interface FeedingChange {
  beneficiaryId: string;
  date: string;
  /** "" clears the cell, which deletes the record. */
  code: string;
}

export function feedingQueueEntries(
  programId: string,
  changes: FeedingChange[],
  actorId: string | null,
): NewUpsert[] {
  return changes.map((c) => ({
    table: FEEDING_TABLE,
    op: c.code ? "upsert" : "delete",
    onConflict: "beneficiary_id,feeding_date",
    scope: programId,
    rowKey: `${c.beneficiaryId}:${c.date}`,
    row: c.code
      ? {
          beneficiary_id: Number(c.beneficiaryId),
          feeding_date: c.date,
          code: c.code,
          recorded_by: actorId ? Number(actorId) : null,
        }
      : { beneficiary_id: Number(c.beneficiaryId), feeding_date: c.date },
    label: `Feeding code on ${c.date}`,
  }));
}

/**
 * Queued feeding codes for these beneficiaries, as `${beneficiaryId}|${date}`
 * → code ("" = cleared). Callers lay these over the stored grid.
 */
export function queuedFeedingCells(
  queued: QueuedUpsert[],
  beneficiaryIds: Iterable<string>,
): Map<string, string> {
  const ids = new Set(beneficiaryIds);
  const out = new Map<string, string>();
  for (const q of queued) {
    if (q.table !== FEEDING_TABLE) continue;
    const id = String(q.row.beneficiary_id);
    if (!ids.has(id)) continue;
    out.set(`${id}|${String(q.row.feeding_date)}`, q.op === "delete" ? "" : String(q.row.code));
  }
  return out;
}

// Weighings ------------------------------------------------------------------

export function measurementQueueEntries(
  programId: string,
  inputs: SbfpMeasurementInput[],
  isBlank: (r: SbfpMeasurementInput) => boolean,
  actorId: string | null,
): NewUpsert[] {
  return inputs.map((r) => {
    const match = { beneficiary_id: Number(r.beneficiary_id), period: r.period };
    return {
      table: MEASUREMENT_TABLE,
      op: isBlank(r) ? "delete" : "upsert",
      onConflict: "beneficiary_id,period",
      scope: programId,
      rowKey: `${r.beneficiary_id}:${r.period}`,
      row: isBlank(r)
        ? match
        : {
            ...match,
            measured_at: r.measured_at || null,
            weight_kg: r.weight_kg,
            height_cm: r.height_cm,
            nutritional_status: r.nutritional_status,
            height_for_age: r.height_for_age,
            remarks: r.remarks?.trim() || null,
            recorded_by: actorId ? Number(actorId) : null,
          },
      label: `${r.period[0].toUpperCase()}${r.period.slice(1)} weighing`,
    };
  });
}

/**
 * Queued weighings for these beneficiaries, as `${period}:${beneficiaryId}` →
 * the queued values, or null for one cleared (to be deleted).
 */
export function queuedMeasurements(
  queued: QueuedUpsert[],
  beneficiaryIds: Iterable<string>,
): Map<string, SbfpMeasurementInput | null> {
  const ids = new Set(beneficiaryIds);
  const out = new Map<string, SbfpMeasurementInput | null>();
  for (const q of queued) {
    if (q.table !== MEASUREMENT_TABLE) continue;
    const id = String(q.row.beneficiary_id);
    if (!ids.has(id)) continue;
    const period = String(q.row.period) as SbfpMeasurementInput["period"];
    const key = `${period}:${id}`;
    if (q.op === "delete") {
      out.set(key, null);
      continue;
    }
    const num = (v: unknown) => (v == null ? null : Number(v));
    out.set(key, {
      beneficiary_id: id,
      period,
      measured_at: (q.row.measured_at as string | null) ?? null,
      weight_kg: num(q.row.weight_kg),
      height_cm: num(q.row.height_cm),
      nutritional_status: (q.row.nutritional_status as SbfpMeasurementInput["nutritional_status"]) ?? null,
      height_for_age: (q.row.height_for_age as SbfpMeasurementInput["height_for_age"]) ?? null,
      remarks: (q.row.remarks as string | null) ?? "",
    });
  }
  return out;
}

// Monitoring entries -------------------------------------------------------------

/**
 * A new monitoring entry, sent as insert-if-absent on its device-made
 * `client_ref` (migration 242), so it is never filed twice.
 */
export function logQueueEntry(
  table: SbfpLogTable,
  programId: string,
  row: Record<string, unknown>,
  clientRef: string,
  label: string,
): NewUpsert {
  return {
    table,
    op: "upsert",
    onConflict: "client_ref",
    ignoreDuplicates: true,
    scope: programId,
    rowKey: clientRef,
    row,
    label,
  };
}
