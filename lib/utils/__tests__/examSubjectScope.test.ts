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

describe("subjectFamily on names as typed on production", () => {
  const cases: [string, string][] = [
    // GMRC (Grades 1-6) and Values Education (7-10)
    ["Good Manners and Right Conduct 6", "gmrc"],
    ["GMRC", "gmrc"],
    ["GMRC4", "gmrc"],
    ["GMRC/ESP", "gmrc"],
    ["Good Moral and Right Conduct - Grade 4", "gmrc"],
    ["GOOD MANNERS AND RIGHT CONDUCT- NEWTON-RANOCO", "gmrc"],
    ["Values Education", "gmrc"],
    ["ESP/Val Ed", "gmrc"],
    ["Edukasyon sa Pagpapakatao", "gmrc"],
    // MAPEH and its components
    ["MAPEH - GRADE 6", "mapeh"],
    ["MAPEH 10 TERM 1 EXAMINATION", "mapeh"],
    ["Music, Arts, Physical Education, and Health", "mapeh"],
    ["Component 1 : Music and Arts", "mapeh"],
    ["Component 2: PE and Health", "mapeh"],
    ["P.E and Health", "mapeh"],
    ["Music/Art", "mapeh"],
    // Araling Panlipunan
    ["TERM 1 EXAM Araling Panlipunan 9", "araling panlipunan"],
    ["ARAL PAN 6", "araling panlipunan"],
    ["ARAL. .PAN", "araling panlipunan"],
    ["Aralin Panlipunan", "araling panlipunan"],
    ["AP", "araling panlipunan"],
    // TLE / EPP
    ["Technology & Livelihood Education", "tle"],
    ["TECHNOLOGY LIVELIHOOD EDUCATION 6", "tle"],
    ["Technology ang Livelihood Education", "tle"],
    ["Edukasyong Pantahan at Pangkabuhayan", "epp"],
    ["TLE/EPP", "tle_epp"],
    // Core subjects, matched on the whole name
    ["MATH 6", "mathematics"],
    ["FIL 6", "filipino"],
    ["English 07", "english"],
    ["READING AND LETERACY", "reading and literacy"],
    // Variants left unmatched before (production, SY 2026-2027)
    ["ENGLISH/READING LITERATURE", "english"],
    ["ENGLISH / JOURNALISM", "english"],
    ["Science and Technology", "science"],
    ["Values", "gmrc"],
    ["Valued Education 9", "gmrc"],
    ["CMRC", "gmrc"],
    ["MAPHE", "mapeh"],
    ["EDUKASYON SA PANGTAHANAN AT PANGKABUHAYAN", "epp"],
    ["ICT 7", "tle_epp"],
    ["Reading & Literacy", "reading and literacy"],
  ];
  it.each(cases)("%s → %s", (name, family) => {
    expect(subjectFamily(name)).toBe(family);
  });

  it("keeps the ARAL programme and other subjects apart from the core subjects", () => {
    expect(subjectFamily("ARAL Math")).toBe("aral math");
    expect(subjectFamily("ARAL Reading")).toBe("aral reading");
    expect(subjectFamily("General Mathematics")).toBe("general mathematics");
    expect(subjectFamily("Filipino sa Piling Larang")).toBe("filipino sa piling larang");
    expect(subjectFamily("Personal Development")).toBe("personal development");
    expect(subjectFamily("Homeroom Guidance")).toBe("homeroom guidance");
    expect(subjectFamily("English for Academic and Professional Purposes")).toBe(
      "english for academic and professional purposes",
    );
    expect(subjectFamily("Journalism")).toBe("journalism");
  });
});

describe("examInTeacherLoad", () => {
  it("shows a Grade 6 GMRC and MAPEH teacher both division exams", () => {
    const load6 = [
      load({ subject_id: "2062", name: "Good Manners and Right Conduct 6", grade_level: 6 }),
      load({ subject_id: "2060", name: "Music and Arts 6", grade_level: 6, mapeh_component: "music_arts" }),
      load({ subject_id: "4754", name: "Physical Education and Health 6", grade_level: 6, mapeh_component: "pe_health" }),
    ];
    expect(examInTeacherLoad(tos("GMRC", 6), load6)).toBe(true);
    expect(examInTeacherLoad(tos("MAPEH", 6), load6)).toBe(true);
    expect(examInTeacherLoad(tos("GMRC", 5), load6)).toBe(false);
    expect(examInTeacherLoad(tos("English", 6), load6)).toBe(false);
  });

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
  it("an untagged ICT subject fits a TLE exam from Grade 7 and an EPP exam below", () => {
    expect(examInTeacherLoad(tos("TLE: ICT", 7), [load({ name: "ICT 7", grade_level: 7 })])).toBe(true);
    expect(examInTeacherLoad(tos("EPP", 5), [load({ name: "ICT", grade_level: 5 })])).toBe(true);
  });
  it("an adviser of a section with no schedules sees every exam at that grade and year", () => {
    const advised = load({ subject_id: "", name: "", grade_level: 4, any_subject: true });
    expect(examInTeacherLoad(tos("MAPEH", 4), [advised])).toBe(true);
    expect(examInTeacherLoad(tos("Filipino", 4), [advised])).toBe(true);
    expect(examInTeacherLoad(tos("Filipino", 5), [advised])).toBe(false);
    expect(examInTeacherLoad({ ...tos("Filipino", 4), school_year: "2025-2026" }, [advised])).toBe(false);
    expect(examInTeacherLoad({ ...tos("Filipino", 4), grade_level: null }, [advised])).toBe(false);
  });
  it("matches nothing with no load", () => {
    expect(examInTeacherLoad(tos("English", 5), [])).toBe(false);
  });
});
