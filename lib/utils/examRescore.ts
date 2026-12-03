/**
 * Re-score an exam's saved results against its current answer key.
 *
 * A scanned result keeps the learner's raw answers (`answers`, migration 132),
 * so its score can always be worked out again. The Results tab and the slips
 * already do that on screen, but the STORED `correct_items` and the class MPS
 * on `sms_exam_results` were written at save time — a sheet scanned before the
 * key was finished (or saved against a key that was later corrected) kept the
 * old score in the Item Analysis pages until it was scanned again. Called after
 * every answer-key save so the stored figures follow the key.
 *
 * A hand-encoded row has no raw answers, only `correct_items`, and nothing to
 * re-score from: it is left exactly as entered. Its class MPS is still
 * recomputed alongside scanned rows in the same section, over the same
 * denominator the scanner uses.
 */

import { scoreAnswers, type AnswerKeyItem } from "@/lib/omr/score";
import { supabase } from "@/lib/supabase/client";
import { computeMps } from "@/lib/utils/itemAnalysis";

export interface StoredResultRow {
  result_id: number;
  student_id: number;
  answers: string[] | null;
  correct_items: number[] | null;
}

export interface RescorePlan {
  /** Rows whose stored correct items change. */
  updates: { result_id: number; student_id: number; correct_items: number[] }[];
  /** New MPS per result (section) that holds at least one scanned row. */
  mpsByResult: Map<number, number>;
  /** Items the scanner scores against: keyed ones, or all when none are. */
  totalItems: number;
}

const sameItems = (a: number[], b: number[]) =>
  a.length === b.length && a.every((n, i) => n === b[i]);

/** Pure: what has to change for `rows` to agree with `key`. */
export function planRescore(
  rows: StoredResultRow[],
  key: AnswerKeyItem[],
): RescorePlan {
  const totalItems = key.filter((i) => i.correctAnswer).length || key.length;
  const updates: RescorePlan["updates"] = [];
  const scoresByResult = new Map<number, number[]>();
  const scanned = new Set<number>();

  for (const row of rows) {
    const stored = [...(row.correct_items ?? [])].sort((a, b) => a - b);
    let correct = stored;
    if (row.answers && row.answers.length > 0) {
      scanned.add(row.result_id);
      correct = scoreAnswers(row.answers, key).correctItems;
      if (!sameItems(correct, stored)) {
        updates.push({
          result_id: row.result_id,
          student_id: row.student_id,
          correct_items: correct,
        });
      }
    }
    const list = scoresByResult.get(row.result_id) ?? [];
    list.push(correct.length);
    scoresByResult.set(row.result_id, list);
  }

  const mpsByResult = new Map<number, number>();
  for (const resultId of scanned) {
    mpsByResult.set(
      resultId,
      computeMps(scoresByResult.get(resultId) ?? [], totalItems),
    );
  }
  return { updates, mpsByResult, totalItems };
}

export interface RescoreOutcome {
  /** Learners whose stored score changed. */
  learners: number;
  /** Sections whose class MPS was recomputed. */
  sections: number;
}

const BATCH = 500;

/** Re-score every saved result of `examId` against `key` and store it. */
export async function rescoreSavedResults(
  examId: string | number,
  key: AnswerKeyItem[],
): Promise<RescoreOutcome> {
  const { data: results, error } = await supabase
    .from("sms_exam_results")
    .select("id")
    .eq("exam_id", Number(examId));
  if (error) throw new Error(error.message);
  const resultIds = (results ?? []).map((r) => Number(r.id));
  if (resultIds.length === 0 || key.length === 0) {
    return { learners: 0, sections: 0 };
  }

  const { data: rows, error: rowsError } = await supabase
    .from("sms_exam_result_students")
    .select("result_id, student_id, answers, correct_items")
    .in("result_id", resultIds)
    .limit(20000);
  if (rowsError) throw new Error(rowsError.message);

  const plan = planRescore(
    (rows ?? []).map((r) => ({
      result_id: Number(r.result_id),
      student_id: Number(r.student_id),
      answers: (r.answers ?? null) as string[] | null,
      correct_items: (r.correct_items ?? null) as number[] | null,
    })),
    key,
  );

  // Every row already exists (the unique key is result_id + student_id), so
  // this upsert only ever updates `correct_items`.
  for (let i = 0; i < plan.updates.length; i += BATCH) {
    const { error: upsertError } = await supabase
      .from("sms_exam_result_students")
      .upsert(plan.updates.slice(i, i + BATCH), {
        onConflict: "result_id,student_id",
      });
    if (upsertError) throw new Error(upsertError.message);
  }

  for (const [resultId, mps] of plan.mpsByResult) {
    const { error: mpsError } = await supabase
      .from("sms_exam_results")
      .update({ mps, total_items: plan.totalItems })
      .eq("id", resultId);
    if (mpsError) throw new Error(mpsError.message);
  }

  return { learners: plan.updates.length, sections: plan.mpsByResult.size };
}
