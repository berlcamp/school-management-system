"use client";

/**
 * Printable exam paper (and optional answer key), rendered from persisted exam
 * data. Pure render — no data fetching.
 */

import { getGradeLevelLabel } from "@/lib/constants";
import {
  EXAM_DEFAULT_DIRECTIONS,
  getExamQuestionTypeLabel,
  optionLetter,
  toRoman,
  type ExamQuestionType,
} from "@/lib/constants/examinations";
import { examImageUrl } from "@/lib/utils/examImages";
import { groupExamParts, type ExamPartSection } from "@/lib/utils/examParts";
import { generateTosTitle } from "@/lib/utils/tos";
import { Fragment } from "react";
import { MathText } from "./MathText";

export interface ExamPreviewHeader {
  title?: string | null;
  version_label: string;
  subject_name: string;
  grade_level: number;
  exam_type: string;
  school_year: string;
  grading_period: number;
  instructions?: string | null;
}

export interface ExamPreviewOption {
  choice_text: string | null;
  is_correct: boolean;
  /** Storage object path of this choice's figure, if any (migration 159). */
  image_path?: string | null;
}

export interface ExamPreviewSubitem {
  prompt_text: string | null;
  correct_answer: string | null;
}

export interface ExamPreviewQuestion {
  item_number: number;
  item_count: number;
  question_type: ExamQuestionType;
  question_text: string | null;
  answer_key: string | null;
  /** Storage object path of the question's figure, if any (migration 159). */
  image_path?: string | null;
  /** The part this question prints under (migration 187); see examParts.ts. */
  part_position?: number | null;
  options: ExamPreviewOption[];
  subitems: ExamPreviewSubitem[];
}

interface ExamPreviewProps {
  header: ExamPreviewHeader;
  questions: ExamPreviewQuestion[];
  /**
   * The exam's `sms_exam_sections` rows — one per printed part, carrying that
   * part's directions. Not keyed by type: a type may open several parts
   * (migration 187). A part with no row falls back to the type's defaults.
   */
  sections?: ExamPartSection[];
  showAnswerKey?: boolean;
}

function correctOptionLetter(q: ExamPreviewQuestion): string {
  const idx = q.options.findIndex((o) => o.is_correct);
  return idx >= 0 ? optionLetter(idx) : "—";
}

/**
 * A figure on the printed paper (migration 159).
 *
 * Sized in millimetres, not pixels: this component IS the print copy (the same
 * markup is portalled out for `window.print()`), and a photo left at its
 * natural size takes a whole sheet. `break-inside: avoid` keeps a figure from
 * being split across two pages, away from the item it belongs to.
 *
 * The `alt` deliberately does not describe the picture — nobody has typed a
 * description, and inventing one is exactly what a test item must not do.
 */
function Figure({
  path,
  maxHeightMm,
}: {
  path?: string | null;
  maxHeightMm: number;
}) {
  const url = examImageUrl(path);
  if (!url) return null;
  return (
    <img
      src={url}
      alt=""
      className="exam-figure mt-1 h-auto max-w-full object-contain"
      style={{ maxHeight: `${maxHeightMm}mm`, breakInside: "avoid" }}
    />
  );
}

function QuestionBody({ q }: { q: ExamPreviewQuestion }) {
  return (
    <>
      {q.question_text && (
        <p>
          <MathText text={q.question_text} />
        </p>
      )}
      <Figure path={q.image_path} maxHeightMm={60} />

      {/* Multiple choice */}
      {q.question_type === "multiple_choice" && (
        // Column-major: A and B down the left column, C and D down the right.
        <div
          className="mt-1 grid grid-flow-col grid-cols-2 gap-x-6 gap-y-0.5"
          style={{
            gridTemplateRows: `repeat(${Math.max(1, Math.ceil(q.options.length / 2))}, auto)`,
          }}
        >
          {q.options.map((o, i) => (
            <div key={i} style={{ breakInside: "avoid" }}>
              <span className="font-medium">{optionLetter(i)}.</span>{" "}
              <MathText text={o.choice_text} />
              <Figure path={o.image_path} maxHeightMm={28} />
            </div>
          ))}
        </div>
      )}

      {/* True / False */}
      {(q.question_type === "true_false" ||
        q.question_type === "modified_true_false") && (
        <p className="mt-1 text-neutral-600">
          _________{" "}
          {q.question_type === "modified_true_false"
            ? "(write TRUE, or the correct word if false)"
            : "(TRUE / FALSE)"}
        </p>
      )}

      {/* Matching */}
      {q.question_type === "matching" && (
        <div className="mt-1 grid grid-cols-2 gap-x-8">
          <div>
            <p className="font-medium underline">Column A</p>
            {q.subitems.map((s, i) => (
              <p key={i}>
                _____ {i + 1}. <MathText text={s.prompt_text} />
              </p>
            ))}
          </div>
          <div>
            <p className="font-medium underline">Column B</p>
            {q.options.map((o, i) => (
              <div key={i} style={{ breakInside: "avoid" }}>
                {optionLetter(i)}. <MathText text={o.choice_text} />
                <Figure path={o.image_path} maxHeightMm={28} />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Completion */}
      {q.question_type === "completion" && q.subitems.length > 0 && (
        <div className="mt-1 space-y-0.5">
          {q.subitems.map((_, i) => (
            <p key={i}>{q.item_number + i}. ______________________</p>
          ))}
        </div>
      )}

      {/* Short answer */}
      {q.question_type === "short_answer" && (
        <p className="mt-1">Answer: ______________________</p>
      )}

      {/* Essay */}
      {q.question_type === "essay" && (
        <div className="mt-1 space-y-3">
          <div className="border-b border-dotted" />
          <div className="border-b border-dotted" />
          <div className="border-b border-dotted" />
        </div>
      )}
    </>
  );
}

/**
 * The questionnaire's typeface by grade level: Kindergarten to Grade 2 in
 * Century Gothic 14px, Grade 3 and up in Bookman Old Style 12px. Both ship
 * with Windows / Microsoft Office; a machine without them prints in the
 * nearest look-alike instead.
 */
export function questionnaireFont(gradeLevel: number) {
  return gradeLevel >= 3
    ? {
        family:
          '"Bookman Old Style", Bookman, "URW Bookman", "URW Bookman L", Georgia, serif',
        size: "12px",
        titleSize: "14px",
      }
    : {
        family:
          '"Century Gothic", CenturyGothic, "URW Gothic", AppleGothic, sans-serif',
        size: "14px",
        titleSize: "16px",
      };
}

export function ExamPreview({
  header,
  questions,
  sections,
  showAnswerKey,
}: ExamPreviewProps) {
  const title = header.title?.trim() || generateTosTitle(header);

  // The printed parts, recovered on the one rule the builder also edits by.
  const parts = groupExamParts(questions, sections);

  const font = questionnaireFont(header.grade_level);

  return (
    <div
      className="exam-preview leading-relaxed text-black"
      style={{ fontFamily: font.family, fontSize: font.size }}
    >
      {/* Heading */}
      <div className="mb-4 text-center">
        <h2 className="font-bold uppercase" style={{ fontSize: font.titleSize }}>
          {title}
        </h2>
        <p className="font-semibold">
          SY {header.school_year}
        </p>
        <p>
          {header.subject_name} · {getGradeLevelLabel(header.grade_level)}
        </p>
      </div>

      <div className="mb-4 flex justify-between">
        <span>Name: _______________________________</span>
        <span>Score: __________</span>
      </div>

      {header.instructions && (
        <p className="mb-3 italic">{header.instructions}</p>
      )}

      <div className="space-y-4">
        {parts.map((part) => (
          // A part is NOT kept whole: one that did not fit in the rest of a
          // page was pushed entirely onto the next, leaving a blank gap. Pages
          // break between questions instead — each question is kept whole
          // below — and the heading stays with the first question.
          <div key={part.partNo}>
            <div className="break-after-avoid">
              <p className="font-bold">
                Part {toRoman(part.partNo)}. {getExamQuestionTypeLabel(part.type)}
              </p>
              <p className="mb-2 italic">
                Directions:{" "}
                {part.section?.instructions?.trim() ||
                  EXAM_DEFAULT_DIRECTIONS[part.type]}
              </p>
            </div>
            <div className="space-y-3">
              {part.questions.map((q) => (
                <div key={q.item_number} className="break-inside-avoid">
                  <div className="flex gap-2">
                    <span className="font-semibold">
                      {q.item_count > 1
                        ? `${q.item_number}–${q.item_number + q.item_count - 1}.`
                        : `${q.item_number}.`}
                    </span>
                    <div className="flex-1">
                      <QuestionBody q={q} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Answer key */}
      {showAnswerKey && (
        <div className="mt-8 border-t border-black pt-3">
          <h3 className="mb-2 font-bold uppercase">Answer Key</h3>
          <div className="grid grid-cols-2 gap-x-8 gap-y-1 sm:grid-cols-3">
            {questions.map((q) => (
              <div key={q.item_number}>
                <span className="font-semibold">
                  {q.item_count > 1
                    ? `${q.item_number}–${q.item_number + q.item_count - 1}`
                    : q.item_number}
                  .
                </span>{" "}
                {q.question_type === "multiple_choice" && correctOptionLetter(q)}
                {(q.question_type === "true_false" ||
                  q.question_type === "modified_true_false" ||
                  q.question_type === "short_answer") &&
                  (q.answer_key ? <MathText text={q.answer_key} /> : "—")}
                {q.question_type === "matching" &&
                  q.subitems
                    .map((s, i) => `${i + 1}-${s.correct_answer || "?"}`)
                    .join(", ")}
                {q.question_type === "completion" &&
                  q.subitems.map((s, i) => (
                    <Fragment key={i}>
                      {i > 0 && "; "}
                      {q.item_number + i}.{" "}
                      {s.correct_answer ? <MathText text={s.correct_answer} /> : "—"}
                    </Fragment>
                  ))}
                {q.question_type === "essay" && (
                  <span className="italic text-neutral-500">
                    {getExamQuestionTypeLabel(q.question_type)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
