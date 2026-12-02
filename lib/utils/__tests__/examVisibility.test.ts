import { describe, expect, it } from "vitest";

import {
  canManageTieredRow,
  examTier,
  visibleTierFilter,
} from "@/lib/utils/examVisibility";

describe("visibleTierFilter", () => {
  it("admits approved division rows, the school's shared rows, and my own school-level rows", () => {
    // A division row I authored is NOT admitted by authorship: my drafts live
    // on the Division pages, and the personal lists must only ever show what
    // QA has approved (migration 194).
    expect(visibleTierFilter("7", "2")).toBe(
      "and(school_id.is.null,review_status.eq.approved),and(school_id.eq.2,is_school_shared.is.true),and(school_id.not.is.null,created_by.eq.7)",
    );
  });

  it("omits the school clause when the reader has no school", () => {
    expect(visibleTierFilter("7", null)).toBe(
      "and(school_id.is.null,review_status.eq.approved),and(school_id.not.is.null,created_by.eq.7)",
    );
  });

  it("drops the shared half for the super admin, so the school's private rows show", () => {
    expect(visibleTierFilter("7", "2", "super admin")).toBe(
      "and(school_id.is.null,review_status.eq.approved),school_id.eq.2,and(school_id.not.is.null,created_by.eq.7)",
    );
    expect(visibleTierFilter("7", "2", "teacher")).toBe(visibleTierFilter("7", "2"));
  });

  it("drops the shared half for the school head, so teachers' private rows show", () => {
    expect(visibleTierFilter("7", "2", "school_head")).toBe(
      "and(school_id.is.null,review_status.eq.approved),school_id.eq.2,and(school_id.not.is.null,created_by.eq.7)",
    );
    expect(visibleTierFilter("7", "2", "registrar")).toBe(visibleTierFilter("7", "2"));
  });

  it("drops the shared half for the assistant school head too", () => {
    expect(visibleTierFilter("7", "2", "assistant_school_head")).toBe(
      "and(school_id.is.null,review_status.eq.approved),school_id.eq.2,and(school_id.not.is.null,created_by.eq.7)",
    );
  });

  it("drops the shared half for the school admin too", () => {
    expect(visibleTierFilter("7", "2", "admin")).toBe(
      "and(school_id.is.null,review_status.eq.approved),school_id.eq.2,and(school_id.not.is.null,created_by.eq.7)",
    );
  });
});

describe("examTier", () => {
  it("places a row by the pair, not by either half alone", () => {
    expect(examTier({ school_id: null, is_school_shared: false })).toBe("division");
    expect(examTier({ school_id: 2, is_school_shared: true })).toBe("school");
    expect(examTier({ school_id: 2, is_school_shared: false })).toBe("private");
    // 160's default: a row predating the flag keeps the visibility it had.
    expect(examTier({ school_id: 2 })).toBe("private");
  });
});

describe("canManageTieredRow", () => {
  const head = { userId: "9", schoolId: "2", type: "school_head" };

  it("lets the author edit their own school-level row", () => {
    expect(
      canManageTieredRow({ school_id: 2, is_school_shared: false, created_by: 9 }, head),
    ).toBe(true);
  });

  it("never offers a division row school-side, even to its author (194)", () => {
    expect(
      canManageTieredRow({ school_id: null, is_school_shared: false, created_by: 9 }, head),
    ).toBe(false);
    expect(
      canManageTieredRow(
        { school_id: null, created_by: 9 },
        { userId: "9", schoolId: "2", type: "teacher" },
      ),
    ).toBe(false);
  });

  it("lets the school's head fix a school-wide row they did not write", () => {
    expect(
      canManageTieredRow({ school_id: 2, is_school_shared: true, created_by: 7 }, head),
    ).toBe(true);
  });

  it("refuses a colleague's private row, and another school's shared one", () => {
    expect(
      canManageTieredRow({ school_id: 2, is_school_shared: false, created_by: 7 }, head),
    ).toBe(false);
    expect(
      canManageTieredRow({ school_id: 3, is_school_shared: true, created_by: 7 }, head),
    ).toBe(false);
  });

  it("refuses a teacher a school-wide row that is not theirs", () => {
    expect(
      canManageTieredRow(
        { school_id: 2, is_school_shared: true, created_by: 7 },
        { userId: "9", schoolId: "2", type: "teacher" },
      ),
    ).toBe(false);
  });
});
