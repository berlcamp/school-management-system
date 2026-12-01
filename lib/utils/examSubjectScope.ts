/**
 * Which exams a teacher sees on the Exam Creator page: their own, plus any
 * whose TOS is for a subject and grade level they are scheduled to teach in
 * that school year.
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
}

export interface ExamTosScope {
  subject_id?: string | number | null;
  subject_name: string | null;
  grade_level: number | null;
  school_year: string | null;
}

const MAPEH_NAMES = /^(mapeh|music|arts?|music and arts|music & arts|physical education|pe|health|pe and health|pe & health)$/;

/**
 * The comparable family of a subject name: lower case, no trailing grade
 * number ("English 5" → "english"), and MAPEH / TLE / EPP components folded
 * into their learning area.
 */
export function subjectFamily(
  name: string | null | undefined,
  components: { mapeh_component?: string | null; tle_component?: string | null } = {},
): string {
  if (components.mapeh_component) return "mapeh";
  let n = (name ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+(\d{1,2}|[ivx]+)$/, "")
    .trim();
  if (MAPEH_NAMES.test(n)) return "mapeh";
  if (/^(epp|edukasyong pantahanan)/.test(n)) return "epp";
  if (/^(tle|technology and livelihood)/.test(n)) return "tle";
  if (components.tle_component) {
    // A tagged component with a school-chosen name ("ICT 6", "Cookery 8").
    return "tle_epp";
  }
  if (n === "math") n = "mathematics";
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
    if (tos.subject_id != null && String(tos.subject_id) === s.subject_id) return true;
    if (tos.grade_level == null || s.grade_level == null) return false;
    if (Number(tos.grade_level) !== Number(s.grade_level)) return false;
    return familiesMatch(
      subjectFamily(tos.subject_name),
      subjectFamily(s.name, s),
    );
  });
}
