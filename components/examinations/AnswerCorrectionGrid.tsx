"use client";

import { MULTI_MARK } from "@/lib/omr/decode";
import { choiceLetter, ROWS_PER_COLUMN } from "@/lib/omr/layout";
import type { AnswerKeyItem, SheetScore } from "@/lib/omr/score";
import { cn } from "@/lib/utils";

/**
 * One button per choice per item: tap a letter to correct what was read, tap
 * the marked letter again to clear it. The key shows as a hollow green circle;
 * the learner's choice is filled — green when right, red when wrong.
 *
 * Items run down columns of 25, as they are printed on the answer sheet, so
 * the grid reads in the same order as the paper beside it.
 *
 * Shared by the scanner's review (before Save) and the Results tab (after).
 */
export function AnswerCorrectionGrid({
  label,
  answers,
  score,
  answerKey,
  onPick,
  disabled = false,
}: {
  /** Names the learner/sheet in each button's accessible label. */
  label: string;
  /** Positional, one per answer-key item. */
  answers: string[];
  score: SheetScore;
  answerKey: AnswerKeyItem[];
  onPick: (index: number, letter: string) => void;
  disabled?: boolean;
}) {
  const columns: number[][] = [];
  for (let start = 0; start < answerKey.length; start += ROWS_PER_COLUMN) {
    columns.push(
      Array.from(
        { length: Math.min(ROWS_PER_COLUMN, answerKey.length - start) },
        (_, i) => start + i,
      ),
    );
  }

  return (
    <div className="flex flex-wrap gap-x-8 gap-y-4">
      {columns.map((indexes) => (
        <div key={indexes[0]} className="flex flex-col gap-y-1.5">
          {indexes.map((index) => {
            const item = answerKey[index];
            const outcome = score.outcomes[index];
            const response = answers[index] ?? "";
            return (
              <div
                key={item.itemNumber}
                className="flex items-center gap-1.5 text-xs"
              >
                <span className="w-6 shrink-0 text-right tabular-nums text-muted-foreground">
                  {item.itemNumber}.
                </span>
                <div className="flex gap-1 sm:gap-0.5">
                  {Array.from({ length: item.choiceCount }, (_, c) => {
                    const letter = choiceLetter(c);
                    const picked = response === letter;
                    const isKey = item.correctAnswer === letter;
                    return (
                      <button
                        key={letter}
                        type="button"
                        aria-label={`${label} item ${item.itemNumber} ${letter}`}
                        aria-pressed={picked}
                        disabled={disabled}
                        onClick={() => onPick(index, letter)}
                        className={cn(
                          "h-7 w-7 rounded-full border text-[11px] font-semibold transition-colors sm:h-5 sm:w-5 sm:text-[10px]",
                          "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
                          "disabled:cursor-not-allowed disabled:opacity-60",
                          picked
                            ? outcome?.status === "correct"
                              ? "border-emerald-700 bg-emerald-600 text-white"
                              : "border-red-700 bg-red-600 text-white"
                            : isKey
                              ? "border-emerald-600 text-emerald-700"
                              : "border-input text-muted-foreground hover:border-foreground/40",
                        )}
                      >
                        {letter}
                      </button>
                    );
                  })}
                </div>
                {response === MULTI_MARK && (
                  <span
                    className="font-semibold text-red-700"
                    title="Two marks were read for this item"
                  >
                    ?
                  </span>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
