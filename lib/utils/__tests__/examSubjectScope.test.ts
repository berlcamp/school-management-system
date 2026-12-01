import { describe, expect, it } from "vitest";
import { TeacherLoadSubject, examInTeacherLoad, subjectFamily } from "../examSubjectScope";

const SY = "2026-2027";
const load = (over: Partial<TeacherLoadSubject>): TeacherLoadSubject => ({
  subject_id: "1",
  name: "English",
  grade_level: 5,
  school_year: SY,
  ...over,
});
const tos = (subject_name: string, grade_level: number, extra: object = {}) => ({
  subject_name,
  grade_level,
  school_year: SY,
  ...extra,
});

describe("subjectFamily", () => {
  it("ignores case and a trailing grade number", () => {
    expect(subjectFamily("ENGLISH")).toBe("english");
    expect(subjectFamily("English 5")).toBe("english");
    expect(subjectFamily("Araling Panlipunan 6")).toBe("araling panlipunan");
    expect(subjectFamily("Language 1")).toBe("language");
    expect(subjectFamily("Math")).toBe("mathematics");
  });
  it("folds MAPEH, TLE and EPP components into their area", () => {
    expect(subjectFamily("Music and Arts", { mapeh_component: "music_arts" })).toBe("mapeh");
    expect(subjectFamily("PE and Health")).toBe("mapeh");
    expect(subjectFamily("MAPEH 6")).toBe("mapeh");
    expect(subjectFamily("TLE: ICT")).toBe("tle");
    expect(subjectFamily("EPP: AFA / FCS / IA")).toBe("epp");
    expect(subjectFamily("Edukasyong Pantahanan at Pangkabuhayan")).toBe("epp");
    expect(subjectFamily("Cookery 8", { tle_component: "fcs" })).toBe("tle_epp");
  });
});

describe("examInTeacherLoad", () => {
  it("matches the same subject and grade in the same school year", () => {
    expect(examInTeacherLoad(tos("English", 5), [load({ name: "ENGLISH 5" })])).toBe(true);
  });
  it("does not match another grade, subject or school year", () => {
    expect(examInTeacherLoad(tos("English", 6), [load({})])).toBe(false);
    expect(examInTeacherLoad(tos("Science", 5), [load({})])).toBe(false);
    expect(examInTeacherLoad({ ...tos("English", 5), school_year: "2025-2026" }, [load({})])).toBe(false);
  });
  it("matches a TOS linked to the subject even when the names differ", () => {
    expect(
      examInTeacherLoad(tos("Reading and Literacy", 1, { subject_id: 9 }), [
        load({ subject_id: "9", name: "Language 1", grade_level: 1 }),
      ]),
    ).toBe(true);
  });
  it("matches a MAPEH TOS for a teacher of one MAPEH component", () => {
    expect(
      examInTeacherLoad(tos("MAPEH", 6), [
        load({ name: "Music and Arts", grade_level: 6, mapeh_component: "music_arts" }),
      ]),
    ).toBe(true);
  });
  it("matches TLE / EPP learning areas for a tagged component at that grade", () => {
    const ict7 = load({ name: "ICT 7", grade_level: 7, tle_component: "ict" });
    expect(examInTeacherLoad(tos("TLE: ICT", 7), [ict7])).toBe(true);
    expect(examInTeacherLoad(tos("TLE", 7), [ict7])).toBe(true);
    expect(examInTeacherLoad(tos("TLE: ICT", 8), [ict7])).toBe(false);
    expect(examInTeacherLoad(tos("English", 7), [ict7])).toBe(false);
  });
  it("matches nothing with no load", () => {
    expect(examInTeacherLoad(tos("English", 5), [])).toBe(false);
  });
});
