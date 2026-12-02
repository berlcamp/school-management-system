/**
 * The three authoring tiers a TOS or an exam can sit in (migration 160).
 *
 *   division    — school_id IS NULL. Visible to every teacher in the division.
 *   school      — school_id set + is_school_shared. Visible to every teacher at
 *                 that school.
 *   private     — school_id set, not shared. Visible only to its author.
 *
 * Before 160 the middle tier did not exist and `school_id set` meant private,
 * which is why `is_school_shared` defaults to false: an existing row keeps
 * exactly the visibility it already had.
 */

export type ExamTier = "division" | "school" | "private";

/** A row shaped enough to place in a tier — `sms_tos` and `sms_exams` both fit. */
export interface TieredRow {
  school_id?: string | number | null;
  is_school_shared?: boolean | null;
}

export function examTier(row: TieredRow): ExamTier {
  if (row.school_id == null) return "division";
  return row.is_school_shared ? "school" : "private";
}

export const EXAM_TIER_LABEL: Record<ExamTier, string> = {
  division: "Division-wide",
  school: "School-wide",
  private: "Private to me",
};

export const EXAM_TIER_HINT: Record<ExamTier, string> = {
  division: "Shared with every teacher in the division.",
  school: "Shared with every teacher at your school.",
  private: "Only you can see this.",
};

/** The badge a list shows against a row that is not the reader's own. */
export const EXAM_TIER_BADGE_CLASS: Record<ExamTier, string> = {
  division: "app__chip_accent",
  school: "app__chip_accent",
  private: "app__chip_neutral",
};

/**
 * Whether this reader sees every row at their active school, private ones
 * included, rather than the three tiers.
 *
 * The school head, the assistant school head and the school admin, because every TOS and exam written at
 * the school is the school's paper and they answer for it — they must be able
 * to find a teacher's private TOS or exam without asking for it to be shared
 * first.
 *
 * And the super admin, who is the system's own account: `AuthGuard` hands
 * them an active school through the override 094/113 established, and they
 * have to be able to reach anything at it to walk a flow end to end — set a
 * key, print the answer sheets, scan them back — which a teacher's private
 * exam otherwise makes impossible without borrowing that teacher's login.
 *
 * It widens READING only, and only within the active school; the division's
 * own rows are already visible to everyone. Managing an exam is a separate
 * question and deliberately not widened here: `canManageTieredRow` mirrors
 * `can_manage_exam` in migration 161, which the database enforces, and a
 * button the database then refuses is worse than no button. A private exam
 * sealed with a release code still shows an empty paper until the reader is
 * given the code (161's `can_read_exam_paper`).
 */
const SEES_EVERY_ROW_TYPES = ["school_head", "assistant_school_head", "admin", "super admin"];

export function seesEveryRowAtSchool(type: string | null | undefined): boolean {
  return SEES_EVERY_ROW_TYPES.includes(type ?? "");
}

/**
 * The PostgREST `.or()` filter for what a teacher-side list may show:
 * APPROVED division rows (194), this school's shared rows, and the reader's
 * own school-level rows. A division row the reader authored is not admitted by
 * authorship — drafts live on the Division pages, and RLS would return them
 * here otherwise.
 *
 * The school clause is nested (`and(...)`) because both halves must hold — a
 * row shared at a *different* school must not appear. It is omitted entirely
 * when the reader has no school, which would otherwise render as
 * `school_id.eq.null` and match nothing useful.
 *
 * `readerType` only matters for the school head, assistant school head, school admin and super admin (see
 * `seesEveryRowAtSchool`), for whom the school clause drops its `is_school_shared` half and so admits
 * the school's private rows as well. Every other role is unaffected whether
 * the argument is passed or not.
 */
export function visibleTierFilter(
  userId: string | number | null,
  schoolId: string | number | null,
  readerType?: string | null,
): string {
  const clauses = ["and(school_id.is.null,review_status.eq.approved)"];
  if (schoolId != null) {
    clauses.push(
      seesEveryRowAtSchool(readerType)
        ? `school_id.eq.${schoolId}`
        : `and(school_id.eq.${schoolId},is_school_shared.is.true)`,
    );
  }
  if (userId != null) clauses.push(`and(school_id.not.is.null,created_by.eq.${userId})`);
  return clauses.join(",");
}

/**
 * Whether this reader may edit the row on the school-side (teacher) pages.
 *
 * Never for a division-tier row, not even for its author: since 194 a division
 * row is edited only on the Division pages while a draft or returned
 * (`canEditReviewRow`), and its release code is held by the division office
 * and QA, not the author — `can_manage_exam` refuses the author, so offering
 * the card here would only produce a button the database then refuses.
 *
 * Otherwise the author always may. A school-wide row is additionally the school's, so its
 * school head / assistant / admin may — which is what makes the tier usable:
 * somebody has to be able to fix the school's own paper when its author is on
 * leave. Mirrors `can_manage_exam` in migration 161, which is the enforced copy.
 */
const SCHOOL_MANAGER_TYPES = ["school_head", "assistant_school_head", "admin"];

export function canManageTieredRow(
  row: TieredRow & { created_by?: string | number | null },
  reader: {
    userId: string | number | null;
    schoolId: string | number | null;
    type?: string | null;
  },
): boolean {
  if (examTier(row) === "division") return false;
  if (reader.userId != null && String(row.created_by) === String(reader.userId))
    return true;
  return (
    examTier(row) === "school" &&
    reader.schoolId != null &&
    String(row.school_id) === String(reader.schoolId) &&
    SCHOOL_MANAGER_TYPES.includes(reader.type ?? "")
  );
}
