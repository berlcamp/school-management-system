/**
 * Printing a questionnaire: a whole Part used to be `break-inside: avoid`, so
 * a Part that did not fit in the rest of a page was pushed onto the next one,
 * leaving a blank gap. Pages now break between questions; each question stays
 * whole and a Part's heading stays with its first question.
 *
 * Set EXAM_PDF=<path> to also write the printed PDF for inspection.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { EXAM_ID, EXAM_PAPER_OPEN, OWNED_EXAM } from "./support/fixtures";
import { installSupabaseMock, seedSession } from "./support/supabaseMock";

const TOS_ID = 55;

const question = (n: number, type: string, part: number) => ({
  id: 10_000 + n,
  exam_id: EXAM_ID,
  item_number: n,
  item_count: 1,
  position: n,
  part_position: part,
  question_type: type,
  question_text: `Which of the following best describes item ${n}? Read the statement carefully before answering.`,
  answer_key: type === "true_false" ? "TRUE" : null,
  image_path: null,
});

const QUESTIONS = [
  ...Array.from({ length: 10 }, (_, i) => question(i + 1, "true_false", 0)),
  ...Array.from({ length: 30 }, (_, i) => question(i + 11, "multiple_choice", 1)),
];
const OPTIONS = QUESTIONS.filter((q) => q.question_type === "multiple_choice").flatMap((q) =>
  ["first", "second", "third", "fourth"].map((c, i) => ({
    id: q.id * 10 + i,
    question_id: q.id,
    position: i,
    choice_text: `${c} choice`,
    is_correct: i === 0,
    image_path: null,
  })),
);

test.beforeEach(async ({ context, baseURL }) => {
  await seedSession(context, baseURL as string);
});

async function openPrint(page: Page, gradeLevel: number) {
  const tos = { ...OWNED_EXAM.tos, grade_level: gradeLevel };
  await installSupabaseMock(
    page,
    {
      sms_exams: [{ ...OWNED_EXAM, tos, tos_id: TOS_ID, instructions: null, is_school_shared: false }],
      sms_tos: [{ id: TOS_ID, ...tos }],
      sms_exam_questions: QUESTIONS,
      sms_exam_options: OPTIONS,
      sms_exam_subitems: [],
      sms_exam_sections: [],
    },
    { ...EXAM_PAPER_OPEN, announcement_unread_count: () => 0 },
  );
  await page.goto("/teacher/examinations/exam");
  await expect(page.getByText(OWNED_EXAM.title).first()).toBeVisible();
  // The list settles after a refetch, which can close a menu opened too early.
  await expect(async () => {
    await page.getByRole("button", { name: "Open menu" }).first().click();
    await page.getByRole("menuitem", { name: "View / Print" }).click({ timeout: 2000 });
  }).toPass();
  await expect(page.getByRole("dialog").getByText("Part II.")).toBeVisible();
  await page.emulateMedia({ media: "print" });
  return page.locator("#exam-print-area");
}

async function fontOf(print: Locator) {
  return print.evaluate((root) => {
    const directions = [...root.querySelectorAll("p")].find((p) =>
      p.textContent?.startsWith("Directions:"),
    )!;
    const preview = root.querySelector(".exam-preview")!;
    return {
      family: getComputedStyle(preview).fontFamily,
      size: getComputedStyle(preview).fontSize,
      directions: getComputedStyle(directions).fontSize,
    };
  });
}

test("a long part flows onto the next page instead of jumping to it", async ({ page }) => {
  const print = await openPrint(page, 5);
  if (process.env.EXAM_PDF) {
    await page.pdf({ path: process.env.EXAM_PDF, preferCSSPageSize: true });
  }
  const styles = await print.evaluate((root) => {
    const heading = [...root.querySelectorAll("p")].find((p) => p.textContent?.startsWith("Part II."));
    const head = heading!.parentElement!;
    const part = head.parentElement!;
    const firstQuestion = head.nextElementSibling!.firstElementChild!;
    return {
      part: getComputedStyle(part).breakInside,
      head: getComputedStyle(head).breakAfter,
      question: getComputedStyle(firstQuestion).breakInside,
    };
  });
  expect(styles).toEqual({ part: "auto", head: "avoid", question: "avoid" });

  // Grade 3 and up prints in Bookman Old Style at 12px, directions included.
  const font = await fontOf(print);
  expect(font.family).toMatch(/^"Bookman Old Style"/);
  expect(font.size).toBe("12px");
  expect(font.directions).toBe("12px");

  // Choices run down the columns: A above B on the left, C above D on the right.
  const box = async (text: string) =>
    (await print.getByText(text).first().boundingBox())!;
  const [a, b, c, d] = await Promise.all(
    ["first choice", "second choice", "third choice", "fourth choice"].map(box),
  );
  expect(b.x).toBeCloseTo(a.x, 0);
  expect(b.y).toBeGreaterThan(a.y);
  expect(c.x).toBeGreaterThan(a.x);
  expect(c.y).toBeCloseTo(a.y, 0);
  expect(d.x).toBeCloseTo(c.x, 0);
  expect(d.y).toBeCloseTo(b.y, 0);
});

test("Kindergarten to Grade 2 prints in Century Gothic at 14px", async ({ page }) => {
  const font = await fontOf(await openPrint(page, 2));
  expect(font.family).toMatch(/^"Century Gothic"/);
  expect(font.size).toBe("14px");
  expect(font.directions).toBe("14px");
});
