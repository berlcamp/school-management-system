/**
 * SBFP offline: Daily Feeding codes and Monitoring entries made while offline
 * are kept on the device and sent when the connection returns.
 */
import { expect, test, type Page } from "@playwright/test";
import { getCurrentSchoolYear } from "../lib/utils/schoolYear";
import { installSupabaseMock, seedSession, TEST_USER, type SupabaseMock } from "./support/supabaseMock";

const account = (type: string) => ({
  id: TEST_USER.systemUserId,
  user_id: TEST_USER.authId,
  email: TEST_USER.email,
  name: TEST_USER.name,
  type,
  school_id: TEST_USER.schoolId,
  is_active: true,
});

const SY = getCurrentSchoolYear();
const PROGRAM = { id: 900, school_id: TEST_USER.schoolId, school_year: SY, focal_person_id: null };
const SECTION = {
  id: 70, name: "Rizal", grade_level: 3, school_id: TEST_USER.schoolId,
  school_year: SY, section_adviser_id: TEST_USER.systemUserId, is_active: true,
};
const STUDENT = {
  id: 501, first_name: "Ana", last_name: "Alpha", middle_name: null, suffix: null,
  lrn: "1", gender: "female", date_of_birth: "2018-05-01", is_4ps: false, ip_ethnic_group: null,
};
const BENEFICIARY = {
  id: 1, program_id: 900, section_id: 70, student_id: 501, classification: "primary",
  is_pregnant: false, has_infant: false, is_dewormed: false, milk_consent: null,
  is_previous_beneficiary: false, is_pardo: false, is_indigent: false, milk_tolerance: null,
  created_by: TEST_USER.systemUserId,
};

async function openModule(page: Page, type: string, extra: Record<string, unknown[]> = {}) {
  await page.clock.setFixedTime(new Date("2026-11-24T08:00:00+08:00"));
  const mock = await installSupabaseMock(
    page,
    {
      sms_users: [account(type)],
      sms_sbfp_settings: [{ id: true, is_enabled: true }],
      sms_sbfp_programs: [PROGRAM],
      sms_sbfp_contacts: [],
      sms_sbfp_kitchens: [],
      sms_sbfp_kitchen_logs: [],
      sms_sbfp_dispatch_logs: [],
      sms_sbfp_receiving_logs: [],
      sms_sbfp_quality_questions: [
        { id: 1, code: "q1", kind: "face", prompt: "Lami ba ang pagkaon?", sort_order: 1, is_active: true },
      ],
      sms_sbfp_quality_responses: [],
      sms_sbfp_beneficiaries: [BENEFICIARY],
      sms_students: [STUDENT],
      sms_sbfp_measurements: [],
      sms_sbfp_feedback: [],
      sms_sbfp_deliveries: [],
      sms_sbfp_delivery_meals: [],
      sms_sbfp_feeding_days: [
        { program_id: 900, feeding_date: "2026-11-23" },
        { program_id: 900, feeding_date: "2026-11-24" },
      ],
      sms_sbfp_feeding_records: [
        { id: 1, beneficiary_id: 1, feeding_date: "2026-11-23", code: "A" },
      ],
      sms_school_calendar_days: [],
      sms_staff_designations: [],
      sms_sections: [SECTION],
      sms_school_settings: [],
      ...extra,
    },
    { announcement_unread_count: () => 0, sbfp_taken_students: () => [] },
  );
  await page.goto("/sbfp");
  await expect(page.getByRole("tab", { name: "Monitoring" })).toBeEnabled();
  return mock;
}

const sbfpWrites = (mock: SupabaseMock, table: string) =>
  mock.writesTo(table).filter((w) => w.method !== "GET");

test.beforeEach(async ({ context, baseURL }) => {
  await seedSession(context, baseURL as string);
});

test("feeding codes saved offline — a code and a cleared cell — are sent when back online", async ({ page, context }) => {
  const mock = await openModule(page, "school_head");
  await page.getByRole("tab", { name: "Daily Feeding" }).click();
  const nov23 = page.getByRole("combobox", { name: /2026-11-23/ });
  const nov24 = page.getByRole("combobox", { name: /2026-11-24/ });
  await expect(nov23).toHaveValue("A");

  await context.setOffline(true);
  await nov24.selectOption("H");
  await nov23.selectOption("");
  await page.getByRole("button", { name: "Save (2)" }).click();

  await expect(page.getByText("You are offline.")).toBeVisible();
  await expect(page.getByText(/2 feeding codes\s+waiting to be sent/)).toBeVisible();
  await expect(nov24).toHaveClass(/bg-amber-50/);
  expect(sbfpWrites(mock, "sms_sbfp_feeding_records")).toHaveLength(0);

  await context.setOffline(false);
  await expect.poll(() => sbfpWrites(mock, "sms_sbfp_feeding_records").length).toBe(2);
  const [write, del] = [
    sbfpWrites(mock, "sms_sbfp_feeding_records").find((w) => w.method === "POST")!,
    sbfpWrites(mock, "sms_sbfp_feeding_records").find((w) => w.method === "DELETE")!,
  ];
  expect(write.body).toEqual([
    expect.objectContaining({ beneficiary_id: 1, feeding_date: "2026-11-24", code: "H" }),
  ]);
  expect(write.url).toContain("on_conflict=beneficiary_id%2Cfeeding_date");
  expect(del.url).toContain("beneficiary_id=eq.1");
  expect(del.url).toContain("feeding_date=eq.2026-11-23");
  await expect(page.getByText("You are offline.")).toBeHidden();
});

test("a monitoring entry filed offline is sent once, as insert-if-absent on its client_ref", async ({ page, context }) => {
  const mock = await openModule(page, "teacher");
  await page.getByRole("tab", { name: "Monitoring" }).click();
  await page.getByRole("tab", { name: "Hot Meals Quality" }).click();
  await expect(page.getByRole("button", { name: "Oo gyud" })).toBeVisible();

  await context.setOffline(true);
  await page.getByRole("button", { name: "Oo gyud" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/kept on this device, not yet sent/)).toBeVisible();
  expect(sbfpWrites(mock, "sms_sbfp_quality_responses")).toHaveLength(0);

  await context.setOffline(false);
  await expect.poll(() => sbfpWrites(mock, "sms_sbfp_quality_responses").length).toBe(1);
  const [w] = sbfpWrites(mock, "sms_sbfp_quality_responses");
  expect(w.url).toContain("on_conflict=client_ref");
  expect(w.body).toEqual([
    expect.objectContaining({
      program_id: 900,
      answers: { "1": 5 },
      client_ref: expect.stringMatching(/^[0-9a-f-]{36}$/),
    }),
  ]);
  await expect(page.getByText(/kept on this device, not yet sent/)).toBeHidden();
});
