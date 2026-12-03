import {
  EDITABLE_REVIEW_STATUSES,
  type ReviewEntity,
  type ReviewStatus,
} from "@/lib/constants/examReview";
import { supabase } from "@/lib/supabase/client";
import { canManageTieredRow, examTier, type TieredRow } from "@/lib/utils/examVisibility";

export interface ReviewRow {
  created_by?: string | number | null;
  school_id?: string | number | null;
  review_status?: ReviewStatus | null;
}

interface AuthorReader {
  userId: string | number | null;
  isAuthorizedAuthor: boolean;
}

function isAuthor(row: ReviewRow, userId: string | number | null): boolean {
  return userId != null && row.created_by != null && String(row.created_by) === String(userId);
}

/** Mirrors `can_edit_tos` / `can_edit_exam` (194) for a division row. */
export function canEditReviewRow(row: ReviewRow, reader: AuthorReader): boolean {
  return (
    reader.isAuthorizedAuthor &&
    isAuthor(row, reader.userId) &&
    row.review_status != null &&
    EDITABLE_REVIEW_STATUSES.includes(row.review_status)
  );
}

/**
 * Reader types that hold an APPROVED division exam's school passcode
 * (can_manage_exam, migration 236: the division office only — QA no longer).
 */
export const DIVISION_CODE_HOLDER_TYPES: readonly string[] = [
  "division_admin",
  "division_type",
  "super admin",
];

export interface ExamKeyReader {
  /** `sms_users.id` (Redux `system_user_id`), never the auth UUID. */
  userId: string | number | null;
  schoolId: string | number | null;
  type: string | null;
  /** Active QA author authorization (useDivisionAuthorStatus). */
  isAuthorizedAuthor: boolean;
}

/**
 * Who may write an exam's answer key and who may hold its release code.
 * Mirrors the database: for a division row the key is written under
 * `can_edit_exam` (its QA-authorized author, while draft / returned) and the
 * code under `can_manage_exam` (division office and QA, once approved) — two
 * different people. School-level rows keep 160's rule for both.
 */
export function examKeyPermissions(
  row: TieredRow & ReviewRow,
  reader: ExamKeyReader,
): { canEditKey: boolean; canHoldCode: boolean; canCorrectKey: boolean } {
  if (examTier(row) === "division") {
    return {
      canEditKey: canEditReviewRow(row, reader),
      canHoldCode:
        row.review_status === "approved" &&
        DIVISION_CODE_HOLDER_TYPES.includes(reader.type ?? ""),
      canCorrectKey: canCorrectApprovedKey(row, reader.type),
    };
  }
  const manages = canManageTieredRow(row, reader);
  return { canEditKey: manages, canHoldCode: manages, canCorrectKey: false };
}

/** Active types `is_exam_qa()` admits (194). */
export const EXAM_QA_TYPES: readonly string[] = ["qa", "super admin"];

/**
 * QA may set the letters of an APPROVED division exam's key — never its item
 * count, choices or points (migration 243, `exam_correct_answer_key`).
 */
export function canCorrectApprovedKey(
  row: TieredRow & ReviewRow,
  type: string | null | undefined,
): boolean {
  return (
    examTier(row) === "division" &&
    row.review_status === "approved" &&
    EXAM_QA_TYPES.includes(type ?? "")
  );
}

/**
 * Store QA's letters for an approved division exam (243). Only items whose
 * letter changed need be sent; returns how many the server changed.
 */
export async function correctApprovedAnswerKey(
  examId: string | number,
  items: { itemNumber: number; correctAnswer: string }[],
  reason: string,
): Promise<number> {
  const { data, error } = await supabase.rpc("exam_correct_answer_key", {
    p_exam_id: Number(examId),
    p_items: items.map((i) => ({
      item_number: i.itemNumber,
      correct_answer: i.correctAnswer,
    })),
    p_reason: reason,
  });
  if (error) throw new Error(error.message);
  return Number(data) || 0;
}

export function availableAuthorActions(
  row: ReviewRow,
  userId: string | number | null,
  isAuthorizedAuthor: boolean,
): ("submit" | "withdraw")[] {
  if (!isAuthor(row, userId)) return [];
  if (row.review_status === "submitted") return ["withdraw"];
  if (isAuthorizedAuthor && (row.review_status === "draft" || row.review_status === "rejected"))
    return ["submit"];
  return [];
}

async function call(fn: string, args: Record<string, unknown>): Promise<{ error: string | null }> {
  const { error } = await supabase.rpc(fn, args);
  return { error: error ? error.message : null };
}

export const submitForReview = (entity: ReviewEntity, id: string | number) =>
  call("exam_review_submit", { p_entity: entity, p_id: Number(id) });
export const withdrawFromReview = (entity: ReviewEntity, id: string | number) =>
  call("exam_review_withdraw", { p_entity: entity, p_id: Number(id) });
export const startReview = (entity: ReviewEntity, id: string | number) =>
  call("exam_review_start", { p_entity: entity, p_id: Number(id) });
export const decideReview = (
  entity: ReviewEntity,
  id: string | number,
  decision: "approve" | "reject",
  comment: string,
) =>
  call("exam_review_decide", {
    p_entity: entity,
    p_id: Number(id),
    p_decision: decision,
    p_comment: comment,
  });
export const reopenReview = (entity: ReviewEntity, id: string | number, comment: string) =>
  call("exam_review_reopen", { p_entity: entity, p_id: Number(id), p_comment: comment });
export const authorizeTeacher = (userId: string | number) =>
  call("exam_qa_authorize", { p_user_id: Number(userId) });
export const revokeTeacher = (userId: string | number, reason: string) =>
  call("exam_qa_revoke", { p_user_id: Number(userId), p_reason: reason });
/**
 * Roles that may hold a division right — writing Division TOS / exams, or
 * adding catalogue competencies (237). Every role but the login-disabled
 * personnel (135/158) and the view-only partner accounts (214, 222). Twin of
 * `exam_qa_type_may_author` in SQL; change one, change the other.
 */
export const DIVISION_RIGHTS_EXCLUDED_TYPES = [
  "accounting",
  "security_guard",
  "utility_worker",
  "region_account",
  "sbfp_viewer",
] as const;
export const canHoldDivisionRights = (type?: string | null): boolean =>
  !!type && !(DIVISION_RIGHTS_EXCLUDED_TYPES as readonly string[]).includes(type);

/** Migration 237: let a user add catalogue competencies — its own grant. */
export const setCompetencyAccess = (userId: string | number, enabled: boolean) =>
  call("exam_qa_set_competency_access", { p_user_id: Number(userId), p_enabled: enabled });
