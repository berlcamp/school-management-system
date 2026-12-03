/**
 * The learners a class record lists — the one rule the Class Record page and
 * the "has this teacher encoded this term?" check (scheduleHandover.ts) share.
 *
 * - An ordinary subject lists the section's enrolled learners (approved,
 *   `ENROLLED_LIFECYCLE_STATUSES`), so a learner who transferred out or
 *   dropped leaves the list.
 * - A selective subject (179) lists its roster, plus anyone who already has a
 *   grade for it, so removing a learner from a roster never hides their
 *   scores.
 *
 * A score held by a learner outside this list is invisible on the page, so
 * the teacher cannot clear it; nothing that asks "did the teacher encode
 * this?" may count it.
 */

import type { supabase as browserClient } from "@/lib/supabase/client";
import { ENROLLED_LIFECYCLE_STATUSES } from "@/lib/constants/enrollment";

type Client = typeof browserClient;

export interface ClassRecordSlot {
  subjectId: number | string;
  sectionId: number | string;
  schoolYear: string;
}

/** Student ids the class record lists. Throws on a read error. */
export async function fetchClassRecordRosterIds(
  supabase: Client,
  slot: ClassRecordSlot,
  isSelective: boolean,
): Promise<string[]> {
  if (isSelective) {
    const [roster, graded] = await Promise.all([
      supabase
        .from("sms_student_subjects")
        .select("student_id")
        .eq("subject_id", slot.subjectId)
        .eq("section_id", slot.sectionId)
        .eq("school_year", slot.schoolYear),
      supabase
        .from("sms_grades")
        .select("student_id")
        .eq("subject_id", slot.subjectId)
        .eq("section_id", slot.sectionId)
        .eq("school_year", slot.schoolYear)
        .gt("grade", 0),
    ]);
    if (roster.error) throw new Error(roster.error.message);
    if (graded.error) throw new Error(graded.error.message);
    return Array.from(
      new Set([
        ...((roster.data ?? []) as { student_id: number }[]).map((d) => String(d.student_id)),
        ...((graded.data ?? []) as { student_id: number }[]).map((g) => String(g.student_id)),
      ]),
    );
  }
  const { data, error } = await supabase
    .from("sms_enrollments")
    .select("student_id")
    .eq("section_id", slot.sectionId)
    .eq("school_year", slot.schoolYear)
    .eq("status", "approved")
    .in("enrollment_status", ENROLLED_LIFECYCLE_STATUSES);
  if (error) throw new Error(error.message);
  return ((data ?? []) as { student_id: number }[]).map((d) => String(d.student_id));
}

/** Whether the subject keeps a per-learner roster (179). Throws on a read error. */
export async function fetchSubjectIsSelective(
  supabase: Client,
  subjectId: number | string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("sms_subjects")
    .select("selective_enrolment, is_madrasah")
    .eq("id", subjectId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const row = data as { selective_enrolment?: boolean | null; is_madrasah?: boolean | null } | null;
  return !!row?.selective_enrolment || !!row?.is_madrasah;
}
