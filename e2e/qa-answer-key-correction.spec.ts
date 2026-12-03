/**
 * QA keys / corrects an approved division exam's answer key (migration 243),
 * against the intercepted Supabase. The database enforces the rules
 * (`exam_correct_answer_key`); these pin what QA's exam page ASKS it, and that
 * saved results are re-scored after.
 */
import { expect, test } from "@playwright/test";
import { installSupabaseMock, seedSession, TEST_USER } from "./support/supabaseMock";

test.beforeEach(async ({ context, baseURL }) => {
  await seedSession(context, baseURL as string);
});

const QA_USER = {
  id: TEST_USER.systemUserId,
  user_id: TEST_USER.authId,
  email: TEST_USER.email,
  name: "QA Reviewer",
  type: "qa",
  school_id: null,
  is_active: true,
};

const exam = (review_status: string) => ({
  id: 8301,
  tos_id: 8101,
  title: "Science 7 Summative",
  version_label: "Set A",
  school_id: null,
  is_school_shared: false,
  created_by: 999,
  is_active: true,
  is_published: true,
  review_status,
  review_comment: null,
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
});

const KEY = [
  { exam_id: 8301, item_number: 1, correct_answer: null, choice_count: 4, points: 1 },
  { exam_id: 8301, item_number: 2, correct_answer: "B", choice_count: 4, points: 1 },
  { exam_id: 8301, item_number: 3, correct_answer: null, choice_count: 4, points: 1 },
];

test("QA keys the missing letters of an approved exam and saved results are re-scored", async ({ page }) => {
  const mock = await installSupabaseMock(
    page,
    {
      sms_users: [QA_USER],
      sms_exams: [exam("approved")],
      sms_exam_questions: [],
      sms_exam_review_events: [],
      sms_exam_answer_keys: KEY,
      sms_exam_results: [{ id: 5101, exam_id: 8301, section_id: 1, mps: 33.33, total_items: 1 }],
      sms_exam_result_students: [
        { result_id: 5101, student_id: 1, answers: ["C", "B", "A"], correct_items: [2] },
        { result_id: 5101, student_id: 2, answers: ["C", "A", "D"], correct_items: [] },
      ],
    },
    { exam_correct_answer_key: () => 2 },
  );
  await page.goto("/qa/exam/8301");

  await expect(page.getByText("Correcting an approved exam's key")).toBeVisible();
  // Item count, choices and paste are not offered on an approved exam.
  await expect(page.getByLabel("Number of items")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Paste key" })).toHaveCount(0);

  // A keyed letter cannot be cleared.
  await page.getByRole("button", { name: "Item 2 answer B" }).click();
  await expect(page.getByRole("button", { name: "Item 2 answer B" })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Item 1 answer C" }).click();
  await page.getByRole("button", { name: "Item 3 answer A" }).click();

  // A reason is required before anything is sent.
  await page.getByRole("button", { name: "Save corrected key" }).click();
  await expect(page.getByText("Give a reason for changing the approved key.")).toBeVisible();
  expect(mock.writesTo("rpc/exam_correct_answer_key")).toHaveLength(0);

  await page.getByLabel("Reason for the change (required)").fill("Key was never entered");
  await page.getByRole("button", { name: "Save corrected key" }).click();
  await expect(page.getByText(/Answer key corrected \(2 items\)/)).toBeVisible();

  const call = mock.writesTo("rpc/exam_correct_answer_key")[0];
  expect(call?.body).toEqual({
    p_exam_id: 8301,
    p_items: [
      { item_number: 1, correct_answer: "C" },
      { item_number: 3, correct_answer: "A" },
    ],
    p_reason: "Key was never entered",
  });

  // Nothing was written to the key table directly.
  expect(mock.writesTo("sms_exam_answer_keys")).toHaveLength(0);

  // Learner 1 now has all three right; learner 2 item 1 only.
  const upsert = mock.writesTo("sms_exam_result_students").find((w) => w.method === "POST");
  expect(upsert?.body).toEqual([
    { result_id: 5101, student_id: 1, correct_items: [1, 2, 3] },
    { result_id: 5101, student_id: 2, correct_items: [1] },
  ]);
  const mpsPatch = mock.writesTo("sms_exam_results").find((w) => w.method === "PATCH");
  expect(mpsPatch?.body).toEqual({ mps: 66.67, total_items: 3 });
});

test("QA reads the key, without editing it, while the exam is under review", async ({ page }) => {
  await installSupabaseMock(page, {
    sms_users: [QA_USER],
    sms_exams: [exam("under_review")],
    sms_exam_questions: [],
    sms_exam_review_events: [],
    sms_exam_answer_keys: KEY,
  });
  await page.goto("/qa/exam/8301");

  await expect(page.getByText("This key is read-only here")).toBeVisible();
  await expect(page.getByText("2 items are not keyed")).toBeVisible();
  await expect(page.getByRole("button", { name: "Item 1 answer A" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save corrected key" })).toHaveCount(0);
});
