/**
 * Which exams a teacher sees on the Exam Creator page: their own, plus any
 * whose TOS is for a subject and grade level they teach in that school year —
 * a subject they are scheduled for, or any subject scheduled in a section they
 * advise (an adviser usually teaches the whole class; see `any_subject` for a
 * section with no schedules yet).
 *
 * A display rule, not access control: RLS (160/194/236) still decides what a
 * teacher may open, and a direct link to an exam keeps working.
 *
 * A TOS names its subject by the division learning area ("English", "MAPEH",
 * "TLE: ICT") and links a school subject only when its author picked one, while
 * schools name subjects freely ("ENGLISH", "English 5", "Music and Arts"). So a
 * subject matches when the TOS links it, or when both reduce to the same
 * family below.
 */

export interface TeacherLoadSubject {
  subject_id: string;
  name: string;
  grade_level: number | null;
  school_year: string;
  mapeh_component?: string | null;
  tle_component?: string | null;
  /**
   * The teacher advises a section of this grade that has no schedules at all,
   * so its subjects are unknown: every exam at this grade and school year
   * counts as theirs. `subject_id` and `name` are then unused.
   */
  any_subject?: boolean;
}

export interface ExamTosScope {
  subject_id?: string | number | null;
  subject_name: string | null;
  grade_level: number | null;
  school_year: string | null;
}

/**
 * Learning areas recognised by keyword, because both sides are typed freely:
 * on production a TOS says "GMRC", "Values Education", "MAPEH - GRADE 6" or
 * "TERM 1 EXAM Araling Panlipunan 9", and a school's subject says "Good
 * Manners and Right Conduct 6", "GMRC/ESP", "Aral Pan" or "Component 1 :
 * Music and Arts". First match wins. GMRC (Grades 1-6) and Values Education
 * (7-10) are one family; the grade check keeps them apart.
 *
 * The ARAL programme ("ARAL Math", "ARAL Reading") must not read as the
 * subject, which is why Mathematics, English, Filipino and Science are
 * matched on the whole name, not on a word inside it. A bare "ICT" is EPP in
 * Grades 4-6 and TLE from Grade 7, so it fits either; the grade check decides.
 */
const FAMILY_RULES: [string, RegExp][] = [
  ["gmrc", /\bgmrc\b|\bcmrc\b|good (manners|moral)|\bval(ues|ued)? ?ed(ucation)?\b|^values?$|\besp\b|edukasyon sa pagpapakatao/],
  ["tle_epp", /(\btle\b|livelihood education).*\bepp\b|\bepp\b.*(\btle\b|livelihood education)|^ict$/],
  ["epp", /\bepp\b|edukasyong? (sa )?(pang?tahanan|pantahan)/],
  ["tle", /\btle\b|(technology|technical|technolgy)( and| ang| &)? livelihood/],
  ["mapeh", /\bmapeh\b|\bmaphe\b|\bmusic\b|physical education|\bp\.? ?e\b|\bhealth\b|^arts?$/],
  ["araling panlipunan", /araling? panlipunan|^aral\W*pan$|^ap$/],
  ["makabansa", /\bmakabansa\b/],
  ["reading and literacy", /^reading (and |& )?l[ie]teracy$|^reading literacy$/],
  ["mathematics", /^math(ematics)?$/],
  ["english", /^english(\s*[\/&]\s*(reading\s*)?(literature|journalism))?$/],
  ["filipino", /^fil(ipino)?$/],
  ["science", /^science( and technology)?$/],
];

/**
 * The comparable family of a subject name: a learning area from
 * FAMILY_RULES, or else the lower-cased name without a trailing grade
 * ("Journalism 5" → "journalism"). MAPEH / TLE / EPP components fold into
 * their learning area.
 */
export function subjectFamily(
  name: string | null | undefined,
  components: { mapeh_component?: string | null; tle_component?: string | null } = {},
): string {
  if (components.mapeh_component) return "mapeh";
  const n = (name ?? "")
    .toLowerCase()
    .replace(/\b(term|quarter|grading)\s*\d+\s*(exam(ination)?|test)?\b/g, " ")
    .replace(/\b(grade|gr\.?)\s*\d{1,2}\b/g, " ")
    .replace(/\btos\b/g, " ")
    .replace(/[\s\-:]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*(\d{1,2}|[ivx]+)$/, "")
    .replace(/[\s\-:]+$/g, "")
    .trim();
  for (const [family, re] of FAMILY_RULES) {
    if (re.test(n)) {
      // A tagged component whose name also says EPP or TLE still fits both.
      if (components.tle_component && (family === "epp" || family === "tle")) return "tle_epp";
      return family;
    }
  }
  // A tagged component with a school-chosen name ("ICT 6", "Cookery 8").
  if (components.tle_component) return "tle_epp";
  return n;
}

function familiesMatch(a: string, b: string): boolean {
  if (a === b) return true;
  // A tagged TLE / EPP component matches either area: the caption switches
  // from EPP to TLE at Grade 7 (174), and the grade check below separates them.
  if (a === "tle_epp") return b === "tle" || b === "epp";
  if (b === "tle_epp") return a === "tle" || a === "epp";
  return false;
}

/** Does this exam's TOS fall within the teacher's load? */
export function examInTeacherLoad(tos: ExamTosScope, load: TeacherLoadSubject[]): boolean {
  if (!tos) return false;
  return load.some((s) => {
    if (tos.school_year && s.school_year !== tos.school_year) return false;
    if (s.any_subject) {
      return tos.grade_level != null && s.grade_level != null &&
        Number(tos.grade_level) === Number(s.grade_level);
    }
    if (tos.subject_id != null && String(tos.subject_id) === s.subject_id) return true;
    if (tos.grade_level == null || s.grade_level == null) return false;
    if (Number(tos.grade_level) !== Number(s.grade_level)) return false;
    return familiesMatch(
      subjectFamily(tos.subject_name),
      subjectFamily(s.name, s),
    );
  });
}
