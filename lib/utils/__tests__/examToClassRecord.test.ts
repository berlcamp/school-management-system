import { describe, expect, it } from "vitest";
import {
  examColumnFor,
  pickRecord,
  planTransfer,
  type ClassRecordTarget,
} from "@/lib/utils/examToClassRecord";

describe("examColumnFor", () => {
  it("maps each TOS exam type to its class record column", () => {
    expect(examColumnFor("Summative Test 1")).toBe("ST1");
    expect(examColumnFor("Summative Test 2")).toBe("ST2");
    for (const t of ["Term Exam", "Term Examination", "Periodical Test", "Quarterly Examination"]) {
      expect(examColumnFor(t)).toBe("TE");
    }
  });

  it("asks the teacher for the old single 'Summative Test' and anything unknown", () => {
    expect(examColumnFor("Summative Test")).toBeNull();
    expect(examColumnFor("")).toBeNull();
    expect(examColumnFor(null)).toBeNull();
  });
});

describe("planTransfer", () => {
  const scores = [
    { studentId: 1, name: "A", points: 30 },
    { studentId: 2, name: "B", points: 25 },
    { studentId: 3, name: "C", points: 40 },
    { studentId: 4, name: "D", points: 10 },
  ];

  it("sorts learners into new, replace, same and carried", () => {
    const plan = planTransfer({
      scores,
      maxPoints: 40,
      hps: 100,
      existing: new Map([
        [2, 20],
        [3, 40],
        [4, 9],
      ]),
      carried: new Set([4]),
    });
    expect(plan.rows.map((r) => r.status)).toEqual(["new", "replace", "same", "carried"]);
    expect(plan.writes).toEqual([
      { studentId: 1, score: 30 },
      { studentId: 2, score: 25 },
    ]);
    expect(plan.hpsFrom).toBe(100);
    expect(plan.hpsTo).toBe(40);
    expect(plan.blockedBy).toEqual([]);
  });

  it("never touches a learner without an exam result, but blocks if their score exceeds the new HPS", () => {
    const ok = planTransfer({
      scores: [scores[0]],
      maxPoints: 40,
      hps: 100,
      existing: new Map([[9, 35]]),
      carried: new Set(),
    });
    expect(ok.writes).toEqual([{ studentId: 1, score: 30 }]);
    expect(ok.blockedBy).toEqual([]);

    const blocked = planTransfer({
      scores: [scores[0]],
      maxPoints: 40,
      hps: 100,
      existing: new Map([[9, 85]]),
      carried: new Set(),
    });
    expect(blocked.blockedBy).toEqual([{ studentId: 9, score: 85 }]);
  });

  it("does not block on a score the send itself replaces, but does on a carried learner's", () => {
    const replaced = planTransfer({
      scores: [scores[0]],
      maxPoints: 40,
      hps: 100,
      existing: new Map([[1, 90]]),
      carried: new Set(),
    });
    expect(replaced.blockedBy).toEqual([]);

    const carried = planTransfer({
      scores: [scores[0]],
      maxPoints: 40,
      hps: 100,
      existing: new Map([[1, 90]]),
      carried: new Set([1]),
    });
    expect(carried.blockedBy).toEqual([{ studentId: 1, score: 90 }]);
    expect(carried.writes).toEqual([]);
  });
});

describe("pickRecord", () => {
  const rec = (recordId: number, subjectName: string): ClassRecordTarget => ({
    recordId,
    subjectId: recordId,
    subjectName,
    isPosted: false,
    unpostedAt: null,
    columns: [],
  });

  it("prefers the subject named by the TOS, exactly then partly", () => {
    const records = [rec(1, "English 7"), rec(2, "Science 7"), rec(3, "Science")];
    expect(pickRecord(records, "Science")?.recordId).toBe(3);
    expect(pickRecord([rec(1, "English 7"), rec(2, "Science 7")], "Science")?.recordId).toBe(2);
    expect(pickRecord(records, "Filipino")?.recordId).toBe(1);
    expect(pickRecord([], "Science")).toBeNull();
  });
});
