/** Attendance: changes made while offline are kept and sent when back online. */
import { expect, test, type Page } from "@playwright/test";
import { installSupabaseMock, seedSession, TEST_USER, type SupabaseMock } from "./support/supabaseMock";

const me = {
  id: TEST_USER.systemUserId,
  user_id: TEST_USER.authId,
  email: TEST_USER.email,
  name: "Test User",
  type: "teacher",
  school_id: TEST_USER.schoolId,
  is_active: true,
};
const sec = {
  id: 70, name: "Rizal", grade_level: 4, school_year: "2026-2027",
  school_id: TEST_USER.schoolId, section_adviser_id: TEST_USER.systemUserId, is_active: true,
};
const learners = [
  { id: 1, lrn: "1", first_name: "Ana", last_name: "Alpha", middle_name: null, gender: "female" },
  { id: 2, lrn: "2", first_name: "Ben", last_name: "Bravo", middle_name: null, gender: "male" },
];

const rows = () => ({
  sms_staff_designations: [], sms_department_head_subjects: [], sms_user_roles: [],
  sms_user_schools: [], sms_role_menu_access: [],
  sms_users: [me],
  sms_sections: [sec],
  sms_students: learners,
  sms_enrollments: learners.map((s) => ({
    id: s.id, student_id: s.id, section_id: 70, school_year: "2026-2027",
    status: "approved", enrollment_status: "active",
  })),
  sms_attendance: [],
  sms_school_calendar_days: [],
  sms_school_settings: [],
});

/** Every attendance row the page upserted, flattened across requests. */
const sentRows = (mock: SupabaseMock) =>
  mock.writesTo("sms_attendance").flatMap((w) => (Array.isArray(w.body) ? w.body : [w.body]));

async function openGrid(page: Page) {
  await page.goto("/attendance?section=70&school_year=2026-2027");
  await page.getByRole("combobox").filter({ hasText: "Select month" }).click();
  await page.getByRole("option", { name: "November 2026" }).click();
  await page.getByRole("button", { name: "View / Record Attendance" }).click();
  const anaAm = page.getByRole("row", { name: /Alpha, Ana/ }).locator("input[type=checkbox]").first();
  await expect(anaAm).toBeEnabled();
  return anaAm;
}

test.beforeEach(async ({ context, baseURL }) => {
  await seedSession(context, baseURL as string);
});

test("an absence marked offline is kept, then sent when back online", async ({ page, context }) => {
  await page.clock.setFixedTime(new Date("2026-11-24T08:00:00Z"));
  const mock = await installSupabaseMock(page, rows(), { announcement_unread_count: () => 0 });
  const anaAm = await openGrid(page);

  await context.setOffline(true);
  await anaAm.click();
  await expect(page.getByText("You are offline.")).toBeVisible();
  await expect(page.getByText(/1 day\s+waiting to be sent/)).toBeVisible();
  await expect(anaAm).toBeChecked();
  expect(sentRows(mock)).toHaveLength(0);

  await context.setOffline(false);
  await expect.poll(() => sentRows(mock)).toEqual([
    expect.objectContaining({
      student_id: 1, section_id: "70", date: "2026-11-02",
      am_present: false, pm_present: true,
    }),
  ]);
  await expect(page.getByText("You are offline.")).toBeHidden();
  await expect(anaAm).toBeChecked();
});

test("Mark All Present on a Wi-Fi with no internet keeps every row for later", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-24T08:00:00Z"));
  const mock = await installSupabaseMock(page, rows(), { announcement_unread_count: () => 0 });
  await openGrid(page);

  // The browser still says it is online; only the request fails.
  const drop = "**/rest/v1/sms_attendance*";
  await page.route(drop, (route) =>
    route.request().method() === "POST" ? route.abort("internetdisconnected") : route.fallback(),
  );
  await page.getByRole("button", { name: "Mark All Present for Entire Month" }).click();
  await expect(page.getByText("You are offline.")).toBeVisible();
  expect(sentRows(mock)).toHaveLength(0);

  await page.unroute(drop);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  // November 2026 has 21 weekdays; two learners.
  await expect.poll(() => sentRows(mock).length).toBe(42);
  expect(sentRows(mock).every((r) => r.am_present === true && r.pm_present === true)).toBe(true);
  await expect(page.getByText("You are offline.")).toBeHidden();
});
