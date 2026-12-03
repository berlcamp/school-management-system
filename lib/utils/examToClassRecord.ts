/**
 * Send an exam's saved scores to the teacher's Class Record.
 *
 * Every class record carries three fixed Examinations columns — ST1, ST2 and
 * TE (`ST_FIXED_ITEMS` in ClassRecordTable) — and the TOS says which one an
 * exam is: Summative Test 1 → ST1, Summative Test 2 → ST2, Term Exam → TE.
 * The exam result names the section and school year, the TOS the grading
 * period. What is left to decide is the subject: a school TOS usually carries
 * one, a division TOS never does (subjects are per school), so the teacher's
 * own records for that section and term are offered and the one whose subject
 * matches the TOS's subject name is picked first.
 *
 * Nothing here is automatic. The teacher opens a preview, sees which column
 * and which learners change, and sends. A learner without an exam result is
 * left alone (never a 0). A learner whose grade was carried over from another
 * school (200) is skipped, as the class record locks their row.
 *
 * The column's Highest Possible Score becomes the exam's total points: a raw
 * score out of 40 typed into a column out of 100 would be a wrong grade. The
 * 162 trigger refuses a score above its HPS and an HPS below a stored score,
 * so the write order follows the direction of the change.
 *
 * After the write the record is posted (`post_class_record_grades`), as its
 * own page does after every score — unless the teacher unposted it (192).
 */

import { supabase } from "@/lib/supabase/client";
import { scheduleCoversPeriod } from "@/lib/utils/scheduleTerms";

export type ExamColumn = "ST1" | "ST2" | "TE";
export const EXAM_COLUMNS: readonly ExamColumn[] = ["ST1", "ST2", "TE"];

/** The class record column an exam of this TOS type belongs in; null = ask. */
export function examColumnFor(examType: string | null | undefined): ExamColumn | null {
  const t = (examType ?? "").trim().toLowerCase();
  if (t === "summative test 1") return "ST1";
  if (t === "summative test 2") return "ST2";
  if (
    t === "term exam" ||
    t === "term examination" ||
    t === "periodical test" ||
    t === "quarterly examination"
  )
    return "TE";
  return null;
}

export interface ExamScoreIn {
  studentId: number;
  name: string;
  /** Points earned on the exam (= correct items when every item is 1 point). */
  points: number;
}

export type TransferStatus = "new" | "replace" | "same" | "carried";

export interface TransferRow {
  studentId: number;
  name: string;
  score: number;
  /** What the column holds now; null = blank. */
  previous: number | null;
  status: TransferStatus;
}

export interface TransferPlan {
  rows: TransferRow[];
  /** Rows that will be written (new + replace). */
  writes: { studentId: number; score: number }[];
  hpsFrom: number;
  hpsTo: number;
  /**
   * Set when the column's HPS cannot drop to the exam total because a learner
   * who did NOT take this exam already has a higher score in it.
   */
  blockedBy: { studentId: number; score: number }[];
}

/** Pure: what sending `scores` into a column holding `existing` would do. */
export function planTransfer(input: {
  scores: ExamScoreIn[];
  maxPoints: number;
  hps: number;
  existing: Map<number, number | null>;
  carried: Set<number>;
}): TransferPlan {
  const { scores, maxPoints, hps, existing, carried } = input;
  const rows: TransferRow[] = scores.map((s) => {
    const previous = existing.get(s.studentId) ?? null;
    const status: TransferStatus = carried.has(s.studentId)
      ? "carried"
      : previous == null
        ? "new"
        : previous === s.points
          ? "same"
          : "replace";
    return { studentId: s.studentId, name: s.name, score: s.points, previous, status };
  });

  const sending = new Set(scores.map((s) => s.studentId));
  const blockedBy: TransferPlan["blockedBy"] = [];
  for (const [studentId, score] of existing) {
    if (score == null) continue;
    // A carried learner keeps their stored score too.
    if (sending.has(studentId) && !carried.has(studentId)) continue;
    if (score > maxPoints) blockedBy.push({ studentId, score });
  }

  return {
    rows,
    writes: rows
      .filter((r) => r.status === "new" || r.status === "replace")
      .map((r) => ({ studentId: r.studentId, score: r.score })),
    hpsFrom: hps,
    hpsTo: maxPoints,
    blockedBy,
  };
}

export interface ClassRecordTarget {
  recordId: number;
  subjectId: number;
  subjectName: string;
  isPosted: boolean;
  unpostedAt: string | null;
  /** The fixed Examinations columns found on the record. */
  columns: { itemId: number; label: ExamColumn; maxScore: number }[];
}

/**
 * The signed-in teacher's class records for this section and term. A school
 * TOS's subject narrows it to that subject; a division TOS has none.
 */
export async function findClassRecords(input: {
  teacherId: number;
  sectionId: number;
  schoolYear: string;
  gradingPeriod: number;
  subjectId: number | null;
}): Promise<ClassRecordTarget[]> {
  let query = supabase
    .from("sms_class_records")
    .select("id, subject_id, is_posted, unposted_at, subject:subject_id(name)")
    .eq("teacher_id", input.teacherId)
    .eq("section_id", input.sectionId)
    .eq("school_year", input.schoolYear)
    .eq("grading_period", input.gradingPeriod);
  if (input.subjectId != null) query = query.eq("subject_id", input.subjectId);
  const { data: records, error } = await query;
  if (error) throw new Error(error.message);
  if (!records || records.length === 0) return [];

  const ids = records.map((r) => Number(r.id));
  const { data: items, error: itemsError } = await supabase
    .from("sms_class_record_items")
    .select("id, class_record_id, label, max_score")
    .in("class_record_id", ids)
    .eq("component", "ST");
  if (itemsError) throw new Error(itemsError.message);

  return records.map((r) => {
    const subject = r.subject as { name?: string } | { name?: string }[] | null;
    const subjectName = Array.isArray(subject) ? subject[0]?.name : subject?.name;
    return {
      recordId: Number(r.id),
      subjectId: Number(r.subject_id),
      subjectName: subjectName ?? "Subject",
      isPosted: !!r.is_posted,
      unpostedAt: (r.unposted_at as string | null) ?? null,
      columns: (items ?? [])
        .filter(
          (i) =>
            Number(i.class_record_id) === Number(r.id) &&
            (EXAM_COLUMNS as readonly string[]).includes(String(i.label)),
        )
        .map((i) => ({
          itemId: Number(i.id),
          label: i.label as ExamColumn,
          maxScore: Number(i.max_score),
        })),
    };
  });
}

/** The record whose subject name best matches the TOS's, else the first. */
export function pickRecord(
  records: ClassRecordTarget[],
  tosSubjectName: string,
): ClassRecordTarget | null {
  if (records.length === 0) return null;
  const want = tosSubjectName.trim().toLowerCase();
  if (want) {
    const exact = records.find((r) => r.subjectName.trim().toLowerCase() === want);
    if (exact) return exact;
    const partial = records.find((r) => {
      const name = r.subjectName.trim().toLowerCase();
      return name.includes(want) || want.includes(name);
    });
    if (partial) return partial;
  }
  return records[0];
}

/** What the column holds now, and who is locked as carried over (200). */
export async function loadColumnState(input: {
  itemId: number;
  subjectId: number;
  sectionId: number;
  schoolYear: string;
  gradingPeriod: number;
}): Promise<{ existing: Map<number, number | null>; carried: Set<number> }> {
  const [{ data: scores, error }, { data: grades, error: gradesError }] =
    await Promise.all([
      supabase
        .from("sms_class_record_scores")
        .select("student_id, raw_score")
        .eq("item_id", input.itemId),
      supabase
        .from("sms_grades")
        .select("student_id, carried_from_school")
        .eq("subject_id", input.subjectId)
        .eq("section_id", input.sectionId)
        .eq("grading_period", input.gradingPeriod)
        .eq("school_year", input.schoolYear)
        .not("carried_from_school", "is", null),
    ]);
  if (error) throw new Error(error.message);
  if (gradesError) throw new Error(gradesError.message);
  return {
    existing: new Map(
      (scores ?? []).map((s) => [
        Number(s.student_id),
        s.raw_score == null ? null : Number(s.raw_score),
      ]),
    ),
    carried: new Set((grades ?? []).map((g) => Number(g.student_id))),
  };
}

/** Does the teacher's schedule cover this term of the subject (223)? */
export async function teacherCoversTerm(input: {
  teacherId: number;
  subjectId: number;
  sectionId: number;
  schoolYear: string;
  gradingPeriod: number;
}): Promise<boolean> {
  const { data, error } = await supabase
    .from("sms_subject_schedules")
    .select("grading_periods")
    .eq("teacher_id", input.teacherId)
    .eq("subject_id", input.subjectId)
    .eq("section_id", input.sectionId)
    .eq("school_year", input.schoolYear);
  if (error) throw new Error(error.message);
  return (data ?? []).some((r) =>
    scheduleCoversPeriod(r.grading_periods as number[] | null, input.gradingPeriod),
  );
}

export interface SendOutcome {
  written: number;
  posted: boolean;
  /** Set when the scores were saved but posting failed. */
  postError: string | null;
}

/** Write the plan into the column, then post the record unless unposted. */
export async function sendToClassRecord(input: {
  record: ClassRecordTarget;
  itemId: number;
  plan: TransferPlan;
}): Promise<SendOutcome> {
  const { record, itemId, plan } = input;
  if (plan.blockedBy.length > 0) {
    throw new Error("The column holds a score above the exam total; nothing was sent.");
  }

  const setHps = async () => {
    if (plan.hpsTo === plan.hpsFrom) return;
    const { error } = await supabase
      .from("sms_class_record_items")
      .update({ max_score: plan.hpsTo })
      .eq("id", itemId);
    if (error) throw new Error(error.message);
  };
  const writeScores = async () => {
    if (plan.writes.length === 0) return;
    const { error } = await supabase.from("sms_class_record_scores").upsert(
      plan.writes.map((w) => ({
        item_id: itemId,
        student_id: w.studentId,
        raw_score: w.score,
      })),
      { onConflict: "item_id,student_id" },
    );
    if (error) throw new Error(error.message);
  };

  // 162: a score may not exceed its HPS, and an HPS may not drop below a
  // stored score. Raise the ceiling before writing; lower it after.
  if (plan.hpsTo > plan.hpsFrom) {
    await setHps();
    await writeScores();
  } else {
    await writeScores();
    await setHps();
  }

  const paused = !record.isPosted && record.unpostedAt != null;
  if (paused) return { written: plan.writes.length, posted: false, postError: null };

  const { error: postError } = await supabase.rpc("post_class_record_grades", {
    p_class_record_id: record.recordId,
  });
  return {
    written: plan.writes.length,
    posted: !postError,
    postError: postError ? postError.message : null,
  };
}
