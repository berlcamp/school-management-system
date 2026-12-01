/** Class Record: scores typed while offline are kept and sent when back online. */
import { expect, test } from "@playwright/test";
import { installSupabaseMock, seedSession, TEST_USER } from "./support/supabaseMock";

const me = {
  id: TEST_USER.systemUserId,
  user_id: TEST_USER.authId,
  email: TEST_USER.email,
  name: "Test User",
  type: "teacher",
  school_id: TEST_USER.schoolId,
  is_active: true,
};
const sec = { id: 70, name: "Rizal", grade_level: 8, school_year: "2026-2027", school_id: TEST_USER.schoolId, shs_curriculum: null, strand: null };
const sub = { id: 50, name: "Science 8", is_graded: true, is_madrasah: false, selective_enrolment: false, mapeh_component: null, tle_component: null, shs_category: null };
const stu = { id: 1, lrn: "1", first_name: "Test", last_name: "Learner", middle_name: null, gender: "female" };
const record = {
  id: 500, subject_id: 50, section_id: 70, school_year: "2026-2027", grading_period: 1,
  teacher_id: TEST_USER.systemUserId, ww_weight: 25, pt_weight: 50, st_weight: 25,
  use_transmutation: true, grading_scheme: "matatag", form_layout: "standard",
  is_posted: true, unposted_at: null, term_start: null, term_end: null,
};
const item = (id: number, component: string, label: string, max: number, weight: number | null, position: number) => ({
  id, class_record_id: 500, block_id: null, component, label, max_score: max, weight, position,
});

test.beforeEach(async ({ context, baseURL }) => {
  await seedSession(context, baseURL as string);
});

const rows = () => ({
  sms_staff_designations: [], sms_department_head_subjects: [], sms_user_roles: [],
  sms_user_schools: [], sms_role_menu_access: [],
  sms_users: [me],
  sms_sections: [sec],
  sms_subjects: [sub],
  sms_students: [stu],
  sms_enrollments: [{ id: 1, student_id: 1, section_id: 70, school_year: "2026-2027", status: "approved", enrollment_status: "active", student: stu, students: stu }],
  sms_subject_schedules: [
    { id: 1, subject_id: 50, section_id: 70, teacher_id: TEST_USER.systemUserId, school_id: TEST_USER.schoolId, school_year: "2026-2027", grading_periods: null, subjects: sub, sections: sec },
      ],
  sms_grades: [],
  sms_class_records: [record],
  sms_class_record_items: [
    item(600, "WW", "Quiz 1", 10, null, 0),
    item(601, "ST", "ST1", 20, 30, 0),
    item(602, "ST", "ST2", 20, 30, 1),
    item(603, "ST", "TE", 40, 40, 2),
      ],
  sms_class_record_scores: [],
  sms_class_record_blocks: [], sms_section_subject_terms: [], sms_student_subjects: [],
  sms_school_settings: [], sms_school_term_dates: [], sms_grade_adjustments: [],
});
const rpcs = { announcement_unread_count: () => 0, post_class_record_grades: () => 1 };

async function openRecord(page: import("@playwright/test").Page) {
  await page.goto("/teacher/class-record");
  await page.getByRole("combobox").filter({ hasText: /subject/i }).first().click();
  await page.getByRole("option", { name: /Science 8/ }).click();
  const cell = page.getByRole("row", { name: /Learner, Test/ }).locator("input").first();
  await expect(cell).toBeEnabled();
  return cell;
}

test("a score typed offline is kept, then sent and posted when back online", async ({ page, context }) => {
  await page.clock.setFixedTime(new Date("2026-11-24T08:00:00Z"));
  const mock = await installSupabaseMock(page, rows(), rpcs);
  const cell = await openRecord(page);

  await context.setOffline(true);
  await cell.fill("8");
  await cell.blur();

  await expect(page.getByText("You are offline.")).toBeVisible();
  await expect(page.getByText(/1 score\s+waiting to be sent/)).toBeVisible();
  await expect(cell).toHaveValue("8");
  await expect(cell).toHaveClass(/bg-amber-50/);
  // Only scores can be entered offline.
  await expect(page.getByRole("button", { name: "Add item" }).first()).toBeDisabled();
  await expect(page.getByRole("button", { name: "Post Grades" })).toBeDisabled();
  expect(mock.writesTo("sms_class_record_scores")).toHaveLength(0);

  await context.setOffline(false);
  await expect(page.getByText("You are offline.")).toBeHidden();
  await expect
    .poll(() => mock.writesTo("sms_class_record_scores").map((w) => w.body))
    .toEqual([{ item_id: 600, student_id: 1, raw_score: 8 }]);
  await expect(cell).not.toHaveClass(/bg-amber-50/);
  await expect
    .poll(() => mock.writesTo("rpc/post_class_record_grades").length, { timeout: 5000 })
    .toBe(1);
});

test("a save that fails on a Wi-Fi with no internet is queued, not lost", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-24T08:00:00Z"));
  const mock = await installSupabaseMock(page, rows(), rpcs);
  const cell = await openRecord(page);

  // The browser still says it is online; only the request fails.
  const drop = "**/rest/v1/sms_class_record_scores*";
  await page.route(drop, (route) =>
    route.request().method() === "POST"
      ? route.abort("internetdisconnected")
      : route.fallback(),
  );
  await cell.fill("7");
  await cell.blur();
  await expect(page.getByText("You are offline.")).toBeVisible();
  await expect(cell).toHaveValue("7");
  expect(mock.writesTo("sms_class_record_scores")).toHaveLength(0);

  await page.unroute(drop);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect
    .poll(() => mock.writesTo("sms_class_record_scores").map((w) => w.body))
    .toEqual([{ item_id: 600, student_id: 1, raw_score: 7 }]);
  await expect(page.getByText("You are offline.")).toBeHidden();
});
