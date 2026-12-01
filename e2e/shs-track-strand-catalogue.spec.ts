/** SHS tracks & strands are a division-maintained list (migration 241). */
import { expect, test } from "@playwright/test";
import { installSupabaseMock, seedSession, TEST_USER } from "./support/supabaseMock";

const SCHOOL_ID = TEST_USER.schoolId;

const person = (type: string, school_id: number | null) => ({
  id: TEST_USER.systemUserId,
  user_id: TEST_USER.authId,
  email: TEST_USER.email,
  name: "Test User",
  type,
  school_id,
  is_active: true,
});

const TRACKS = [
  { code: "academic", label: "Academic", sort_order: 1, is_active: true },
  { code: "techpro", label: "TechPro", sort_order: 2, is_active: true },
  { code: "sports", label: "Sports", sort_order: 3, is_active: false },
];
const STRANDS = [
  { code: "stem", track_code: "academic", label: "STEM", sort_order: 1, is_active: true },
  { code: "gas", track_code: "academic", label: "GAS", sort_order: 2, is_active: false },
  { code: "techpro_ict", track_code: "techpro", label: "ICT Cluster", sort_order: 1, is_active: true },
  { code: "sports", track_code: "sports", label: "Sports", sort_order: 1, is_active: true },
];

const BASE = {
  sms_staff_designations: [], sms_department_head_subjects: [], sms_user_roles: [],
  sms_user_schools: [], sms_role_menu_access: [],
  sms_schools: [{ id: SCHOOL_ID, name: "Test School", is_active: true, school_type: "secondary" }],
  sms_shs_tracks: TRACKS,
  sms_shs_strands: STRANDS,
};

test.beforeEach(async ({ context, baseURL }) => {
  await seedSession(context, baseURL as string);
});

test("a school fills in the division's list, retired strands hidden unless they hold figures", async ({ page }) => {
  let saved: Record<string, unknown> | null = null;
  await installSupabaseMock(
    page,
    {
      ...BASE,
      sms_users: [person("school_head", SCHOOL_ID)],
      sms_division_report_submissions: [
        { id: 40, school_id: SCHOOL_ID, school_year: "2026-2027", semester: 1, report_type: "track_strand", status: "draft", notes: null },
      ],
      // GAS was retired after this school entered figures for it.
      sms_report_track_strand_rows: [
        { submission_id: 40, track: "academic", strand: "gas", grade_level: 11, male: 3, female: 2 },
      ],
    },
    {
      announcement_unread_count: () => 0,
      upsert_track_strand_rows: (args) => ((saved = args), null),
    },
  );
  await page.goto("/reports/division-submission/track-strand?sy=2026-2027&sem=1");

  await expect(page.getByText("TechPro track")).toBeVisible();
  await expect(page.getByRole("cell", { name: "ICT Cluster" }).first()).toBeVisible();
  // A retired track with no figures is gone; a retired strand with figures stays.
  await expect(page.getByText("Sports track")).toBeHidden();
  await expect(page.getByRole("cell", { name: /GAS\s*Retired/ }).first()).toBeVisible();

  const ictG11 = page.getByRole("row", { name: /ICT Cluster G11/ });
  await ictG11.locator("input").first().fill("4");
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page.getByText("Draft saved.")).toBeVisible();
  expect(saved).toMatchObject({
    p_submission_id: 40,
    p_rows: expect.arrayContaining([
      { track: "techpro", strand: "techpro_ict", grade_level: 11, male: 4, female: 0 },
      { track: "academic", strand: "gas", grade_level: 11, male: 3, female: 2 },
    ]),
  });
});

test("the division office adds a track and a strand", async ({ page }) => {
  const mock = await installSupabaseMock(
    page,
    { ...BASE, sms_users: [person("division_admin", null)] },
    {
      announcement_unread_count: () => 0,
      division_track_strand_actual: () => [],
      division_track_strand_summary: () => [],
    },
  );
  await page.goto("/division/reports/track-strand");
  await page.getByRole("button", { name: "Manage tracks & strands" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Track name TechPro")).toBeVisible();

  await dialog.getByLabel("New track name").fill("Arts & Design");
  await dialog.getByRole("button", { name: "Add track" }).click();
  await expect.poll(() => mock.writesTo("sms_shs_tracks").map((w) => w.body)).toEqual([
    { code: "arts_design", label: "Arts & Design", sort_order: 4 },
  ]);

  await dialog.getByLabel("New strand in TechPro").fill("Agri-Fishery Cluster");
  await dialog.getByRole("button", { name: "Add strand" }).nth(1).click();
  await expect.poll(() => mock.writesTo("sms_shs_strands").map((w) => w.body)).toEqual([
    { code: "agri_fishery_cluster", track_code: "techpro", label: "Agri-Fishery Cluster", sort_order: 2 },
  ]);

  await dialog.getByLabel("Strand name STEM").fill("STEM (Science)");
  await dialog.getByLabel("Strand name STEM").blur();
  await expect
    .poll(() => mock.writesTo("sms_shs_strands").filter((w) => w.method === "PATCH").map((w) => w.body))
    .toEqual([{ label: "STEM (Science)" }]);
});

test("a school head does not get the editor", async ({ page }) => {
  await installSupabaseMock(
    page,
    { ...BASE, sms_users: [person("school_head", SCHOOL_ID)] },
    { announcement_unread_count: () => 0 },
  );
  await page.goto("/reports/division-submission/track-strand?sy=2026-2027&sem=1");
  await expect(page.getByText("The division office maintains the list.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Manage tracks & strands" })).toHaveCount(0);
});
