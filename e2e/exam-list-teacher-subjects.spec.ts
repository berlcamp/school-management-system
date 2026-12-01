/**
 * Exam Creator for a teacher: their own exams, plus exams for the subjects and
 * grade levels they are scheduled to teach that school year — nothing else.
 */
import { expect, test } from "@playwright/test";
import { installSupabaseMock, seedSession, TEST_USER } from "./support/supabaseMock";

const SY = "2026-2027";
const me = (type: string) => ({
  id: TEST_USER.systemUserId,
  user_id: TEST_USER.authId,
  email: TEST_USER.email,
  name: "Test User",
  type,
  school_id: TEST_USER.schoolId,
  is_active: true,
});

const exam = (id: number, title: string, subject_name: string, grade_level: number, extra: object = {}) => ({
  id,
  title,
  version_label: "Set A",
  tos_id: id,
  school_id: TEST_USER.schoolId,
  is_school_shared: true,
  created_by: 900,
  is_active: true,
  review_status: null,
  created_at: `2026-10-${String(id % 28 + 1).padStart(2, "0")}T00:00:00Z`,
  tos: {
    subject_id: null,
    subject_name,
    grade_level,
    exam_type: "Summative Test 1",
    grading_period: 1,
    school_year: SY,
    title: `${subject_name} ${grade_level} TOS`,
  },
  ...extra,
});

const EXAMS = [
  exam(1, "English 5 — shared by a colleague", "English", 5),
  exam(2, "Music 6 — MAPEH", "MAPEH", 6),
  exam(3, "My own Science 4", "Science", 4, { created_by: TEST_USER.systemUserId, is_school_shared: false }),
  exam(4, "English 6 — not my grade", "English", 6),
  exam(5, "Mathematics 5 — not my subject", "Mathematics", 5, { school_id: null, review_status: "approved" }),
  exam(6, "English 5 — last school year", "English", 5, {
    tos: { subject_id: null, subject_name: "English", grade_level: 5, exam_type: "Summative Test 1", grading_period: 1, school_year: "2025-2026", title: "old" },
  }),
];

const SCHEDULES = [
  {
    teacher_id: TEST_USER.systemUserId,
    subject_id: 50,
    school_year: SY,
    section: { grade_level: 5 },
    subject: { name: "ENGLISH 5", grade_level: 5, mapeh_component: null, tle_component: null },
  },
  {
    teacher_id: TEST_USER.systemUserId,
    subject_id: 51,
    school_year: SY,
    section: { grade_level: 6 },
    subject: { name: "Music and Arts", grade_level: 6, mapeh_component: "music_arts", tle_component: null },
  },
];

test.beforeEach(async ({ context, baseURL }) => {
  await seedSession(context, baseURL as string);
});

test("a teacher sees only their own exams and those for subjects they teach", async ({ page }) => {
  await installSupabaseMock(
    page,
    { sms_users: [me("teacher")], sms_exams: EXAMS, sms_subject_schedules: SCHEDULES },
    { announcement_unread_count: () => 0 },
  );
  await page.goto("/teacher/examinations/exam");

  await expect(page.getByText("English 5 — shared by a colleague")).toBeVisible();
  await expect(page.getByText("Music 6 — MAPEH")).toBeVisible();
  await expect(page.getByText("My own Science 4")).toBeVisible();
  for (const hidden of ["English 6 — not my grade", "Mathematics 5 — not my subject", "English 5 — last school year"]) {
    await expect(page.getByText(hidden)).toHaveCount(0);
  }
});

test("a teacher with no load sees only their own exams", async ({ page }) => {
  await installSupabaseMock(
    page,
    { sms_users: [me("teacher")], sms_exams: EXAMS, sms_subject_schedules: [] },
    { announcement_unread_count: () => 0 },
  );
  await page.goto("/teacher/examinations/exam");
  await expect(page.getByText("My own Science 4")).toBeVisible();
  await expect(page.getByText("English 5 — shared by a colleague")).toHaveCount(0);
});

test("a school head still sees every exam", async ({ page }) => {
  await installSupabaseMock(
    page,
    { sms_users: [me("school_head")], sms_exams: EXAMS, sms_subject_schedules: [] },
    { announcement_unread_count: () => 0 },
  );
  await page.goto("/teacher/examinations/exam");
  await expect(page.getByText("English 6 — not my grade")).toBeVisible();
  await expect(page.getByText("Mathematics 5 — not my subject")).toBeVisible();
});
