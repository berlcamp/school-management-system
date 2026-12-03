"use client";

/**
 * Correct one learner's saved answers from the Results tab.
 *
 * The scanner already lets a teacher fix a misread before Save; this is the
 * same grid for a result that is already stored, so a misread found later does
 * not need the sheet scanned again. It rewrites that learner's `answers` and
 * `correct_items` (132) and then recomputes the class MPS from every stored
 * learner, exactly as the scanner's save does.
 *
 * A hand-encoded row (no raw answers) opens with the key's letter on each item
 * it got right and a blank elsewhere — what `correct_items` can tell us — and
 * saving it records the letters the teacher picked.
 */

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { scoreAnswers, type AnswerKeyItem } from "@/lib/omr/score";
import { supabase } from "@/lib/supabase/client";
import { computeMps } from "@/lib/utils/itemAnalysis";
import { Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { AnswerCorrectionGrid } from "./AnswerCorrectionGrid";

export interface CorrectionTarget {
  studentId: number;
  name: string;
  /** Saved raw answers; empty for a hand-encoded row. */
  answers: string[];
  correctItems: number[];
}

/** Positional answers for the grid, one per key item. */
export function initialAnswers(
  target: Pick<CorrectionTarget, "answers" | "correctItems">,
  answerKey: AnswerKeyItem[],
): string[] {
  if (target.answers.length > 0) {
    return answerKey.map((_, i) => target.answers[i] ?? "");
  }
  const correct = new Set(target.correctItems);
  return answerKey.map((item) =>
    correct.has(item.itemNumber) ? (item.correctAnswer ?? "") : "",
  );
}

export function CorrectSavedAnswersDialog({
  open,
  onOpenChange,
  target,
  resultId,
  answerKey,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: CorrectionTarget | null;
  resultId: number | null;
  answerKey: AnswerKeyItem[];
  onSaved: () => void;
}) {
  const [answers, setAnswers] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && target) setAnswers(initialAnswers(target, answerKey));
  }, [open, target, answerKey]);

  const original = useMemo(
    () => (target ? initialAnswers(target, answerKey) : []),
    [target, answerKey],
  );
  const before = useMemo(
    () => scoreAnswers(original, answerKey),
    [original, answerKey],
  );
  const score = useMemo(
    () => scoreAnswers(answers, answerKey),
    [answers, answerKey],
  );
  const changedItems = answerKey
    .filter((_, i) => (answers[i] ?? "") !== (original[i] ?? ""))
    .map((item) => item.itemNumber);

  const pick = (index: number, letter: string) =>
    setAnswers((prev) => {
      const next = [...prev];
      next[index] = next[index] === letter ? "" : letter;
      return next;
    });

  const handleSave = async () => {
    if (!target || resultId == null || saving) return;
    if (changedItems.length === 0) {
      onOpenChange(false);
      return;
    }
    setSaving(true);
    try {
      const { error } = await supabase
        .from("sms_exam_result_students")
        .update({ answers, correct_items: score.correctItems })
        .eq("result_id", resultId)
        .eq("student_id", target.studentId);
      if (error) throw new Error(error.message);

      // Class MPS from every stored learner, as the scanner's save does.
      const scorableCount =
        answerKey.filter((i) => i.correctAnswer).length || answerKey.length;
      const { data: stored, error: storedError } = await supabase
        .from("sms_exam_result_students")
        .select("correct_items")
        .eq("result_id", resultId);
      if (storedError) throw new Error(storedError.message);
      const mps = computeMps(
        (stored ?? []).map((r) => ((r.correct_items ?? []) as number[]).length),
        scorableCount,
      );
      const { error: mpsError } = await supabase
        .from("sms_exam_results")
        .update({ mps })
        .eq("id", resultId);
      if (mpsError) throw new Error(mpsError.message);

      toast.success(
        `Saved. ${target.name}: ${before.correctCount} → ${score.correctCount} / ${score.scorableCount}.`,
      );
      onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !saving && onOpenChange(o)}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Correct answers — {target?.name}</DialogTitle>
          <DialogDescription>
            Tap a letter to change what was recorded; tap it again to clear it.
            A hollow green circle is the key; a filled circle is the
            learner&apos;s answer — green when right, red when wrong.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
          <span>
            Score{" "}
            <span className="font-semibold tabular-nums">
              {score.correctCount} / {score.scorableCount}
            </span>
            {score.correctCount !== before.correctCount && (
              <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                (was {before.correctCount})
              </span>
            )}
          </span>
          {changedItems.length > 0 && (
            <span className="text-xs text-muted-foreground">
              Changed item{changedItems.length === 1 ? "" : "s"}:{" "}
              {changedItems.join(", ")}
            </span>
          )}
        </div>

        <div className="max-h-[60vh] overflow-y-auto rounded-md border bg-muted/30 p-3">
          <AnswerCorrectionGrid
            label={target?.name ?? ""}
            answers={answers}
            score={score}
            answerKey={answerKey}
            onPick={pick}
            disabled={saving}
          />
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            onClick={handleSave}
            disabled={saving || changedItems.length === 0}
          >
            {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Save correction
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
