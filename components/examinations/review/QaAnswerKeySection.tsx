"use client";

/**
 * The exam's answer key on QA's exam page.
 *
 * While the exam is under review QA reads the key here before deciding (an
 * exam cannot be approved with an unkeyed bubbled item, 243). Once approved,
 * QA may key or correct its letters — the only change an approved exam still
 * takes — and the saved results of every school are re-scored.
 */

import { useAppSelector } from "@/lib/redux/hook";
import type { ReviewStatus } from "@/lib/constants/examReview";
import type { AnswerKeyItem } from "@/lib/omr/score";
import { fetchAnswerKey } from "@/lib/utils/examAnswerKey";
import { canCorrectApprovedKey } from "@/lib/utils/examReview";
import { useEffect, useState } from "react";
import { AnswerKeyEditor } from "../AnswerKeyEditor";

export function QaAnswerKeySection({
  examId,
  reviewStatus,
  onSaved,
}: {
  examId: string;
  reviewStatus: ReviewStatus | null;
  onSaved: () => void;
}) {
  const type = useAppSelector((state) => state.user.user?.type ?? null);
  const [answerKey, setAnswerKey] = useState<AnswerKeyItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    fetchAnswerKey(examId)
      .then((key) => isMounted && setAnswerKey(key))
      .catch((err) => isMounted && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      isMounted = false;
    };
  }, [examId]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (answerKey === null) return <p className="text-sm text-muted-foreground">Loading the key…</p>;

  const canCorrect = canCorrectApprovedKey(
    { school_id: null, is_school_shared: false, review_status: reviewStatus },
    type,
  );

  return (
    <AnswerKeyEditor
      examId={examId}
      answerKey={answerKey}
      canEdit={canCorrect}
      lettersOnly={canCorrect}
      onChange={setAnswerKey}
      onSaved={(saved) => {
        setAnswerKey(saved);
        onSaved();
      }}
    />
  );
}
