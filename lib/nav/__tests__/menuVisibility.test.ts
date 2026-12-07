import { describe, expect, it } from "vitest";
import { buildNavSections, isHideable, type NavContext } from "@/lib/nav/buildNavSections";

const ctx = (userType: string, hiddenItems?: ReadonlySet<string>, overrides?: ReadonlyMap<string, boolean>): NavContext => ({
  userType,
  isTutor: false,
  hasDesignation: () => false,
  helpdesk: { enabled: false, isStaff: false },
  sbfpEnabled: true,
  needsReviewEnabled: true,
  hiddenItems,
  overrides,
});

const urls = (c: NavContext) => buildNavSections(c).flatMap((s) => s.items.map((i) => i.url));

describe("menu hidden for everyone (244)", () => {
  const someTeacherUrl = urls(ctx("teacher")).find((u) => isHideable(u))!;

  it("drops a hidden page from a role's menu", () => {
    expect(urls(ctx("teacher"))).toContain(someTeacherUrl);
    expect(urls(ctx("teacher", new Set([someTeacherUrl])))).not.toContain(someTeacherUrl);
  });

  it("wins over a Role Permissions 'on'", () => {
    const hidden = new Set([someTeacherUrl]);
    const on = new Map([[someTeacherUrl, true]]);
    expect(urls(ctx("teacher", hidden, on))).not.toContain(someTeacherUrl);
  });

  it("keeps the page for the super admin, marked hidden", () => {
    const url = urls(ctx("super admin")).find((u) => isHideable(u))!;
    const items = buildNavSections(ctx("super admin", new Set([url]))).flatMap((s) => s.items);
    expect(items.find((i) => i.url === url)?.hidden).toBe(true);
  });

  it("never hides Home or the super admin's own pages", () => {
    const hidden = new Set(["/home", "/division/module-settings"]);
    expect(isHideable("/home")).toBe(false);
    expect(urls(ctx("teacher", hidden))).toContain("/home");
    const superItems = buildNavSections(ctx("super admin", hidden)).flatMap((s) => s.items);
    expect(superItems.find((i) => i.url === "/division/module-settings")?.hidden).toBeUndefined();
  });

  it("drops a group left empty", () => {
    const teacherSections = buildNavSections(ctx("teacher"));
    const all = new Set(teacherSections.flatMap((s) => s.items.map((i) => i.url)).filter(isHideable));
    const labels = buildNavSections(ctx("teacher", all)).map((s) => s.label);
    for (const s of teacherSections) {
      if (s.items.every((i) => isHideable(i.url))) expect(labels).not.toContain(s.label);
    }
  });
});
