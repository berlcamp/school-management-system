import { describe, expect, it } from "vitest";
import type { AnswerKeyItem } from "@/lib/omr/score";
import { planRescore } from "../examRescore";

const key = (letters: (string | null)[]): AnswerKeyItem[] =>
  letters.map((correctAnswer, i) => ({
    itemNumber: i + 1,
    correctAnswer,
    choiceCount: 4,
    points: 1,
  }));

describe("planRescore", () => {
  it("scores sheets scanned before any answer was keyed once the key is set", () => {
    const rows = [
      { result_id: 1, student_id: 10, answers: ["A", "B", "C", "D"], correct_items: [] },
      { result_id: 1, student_id: 11, answers: ["A", "C", "C", ""], correct_items: [] },
    ];
    const plan = planRescore(rows, key(["A", "B", "C", "D"]));

    expect(plan.updates).toEqual([
      { result_id: 1, student_id: 10, correct_items: [1, 2, 3, 4] },
      { result_id: 1, student_id: 11, correct_items: [1, 3] },
    ]);
    expect(plan.totalItems).toBe(4);
    // (4 + 2) / 2 = 3 of 4 = 75%
    expect(plan.mpsByResult.get(1)).toBe(75);
  });

  it("leaves a row alone when its stored score already agrees", () => {
    const rows = [
      { result_id: 1, student_id: 10, answers: ["A", "B"], correct_items: [2, 1] },
    ];
    const plan = planRescore(rows, key(["A", "B"]));
    expect(plan.updates).toEqual([]);
    expect(plan.mpsByResult.get(1)).toBe(100);
  });

  it("never rewrites a hand-encoded row, but counts it in its section's MPS", () => {
    const rows = [
      { result_id: 1, student_id: 10, answers: [], correct_items: [1] },
      { result_id: 1, student_id: 11, answers: ["A", "B"], correct_items: [] },
    ];
    const plan = planRescore(rows, key(["A", "B"]));
    expect(plan.updates).toEqual([
      { result_id: 1, student_id: 11, correct_items: [1, 2] },
    ]);
    // (1 + 2) / 2 = 1.5 of 2 = 75%
    expect(plan.mpsByResult.get(1)).toBe(75);
  });

  it("does not touch a section that holds only hand-encoded rows", () => {
    const rows = [
      { result_id: 2, student_id: 10, answers: null, correct_items: [1] },
    ];
    const plan = planRescore(rows, key(["A", "B"]));
    expect(plan.updates).toEqual([]);
    expect(plan.mpsByResult.has(2)).toBe(false);
  });

  it("drops a corrected item from every learner who had the old letter", () => {
    const rows = [
      { result_id: 1, student_id: 10, answers: ["A", "B"], correct_items: [1, 2] },
    ];
    // Item 2's key was B; the teacher corrects it to C.
    const plan = planRescore(rows, key(["A", "C"]));
    expect(plan.updates).toEqual([
      { result_id: 1, student_id: 10, correct_items: [1] },
    ]);
    expect(plan.mpsByResult.get(1)).toBe(50);
  });
});
