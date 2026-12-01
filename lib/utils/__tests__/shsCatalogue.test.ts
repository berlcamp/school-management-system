import { describe, expect, it } from "vitest";
import { SHS_STRANDS, SHS_TRACKS } from "@/lib/constants/shs";
import {
  ShsCatalogue,
  codeFromLabel,
  fallbackCatalogue,
  groupCatalogue,
  orderedStrandCodes,
  strandLabel,
  trackForStrand,
} from "../shsCatalogue";

const cat = (): ShsCatalogue => ({
  tracks: [
    { code: "tvl", label: "TVL", sort_order: 2, is_active: true },
    { code: "academic", label: "Academic", sort_order: 1, is_active: true },
    { code: "old", label: "Old", sort_order: 3, is_active: false },
    { code: "empty", label: "Empty", sort_order: 4, is_active: true },
  ],
  strands: [
    { code: "abm", track_code: "academic", label: "ABM", sort_order: 2, is_active: true },
    { code: "stem", track_code: "academic", label: "STEM", sort_order: 1, is_active: true },
    { code: "gone", track_code: "academic", label: "Gone", sort_order: 3, is_active: false },
    { code: "tvl_he", track_code: "tvl", label: "HE", sort_order: 1, is_active: true },
    { code: "legacy", track_code: "old", label: "Legacy", sort_order: 1, is_active: true },
  ],
});

describe("fallbackCatalogue", () => {
  it("is exactly the constants' list, which migration 241 seeds", () => {
    const c = fallbackCatalogue();
    expect(c.tracks.map((t) => t.code)).toEqual(SHS_TRACKS.map((t) => t.value));
    expect(c.strands.map((s) => [s.code, s.track_code, s.label])).toEqual(
      SHS_STRANDS.map((s) => [s.code, s.track, s.label]),
    );
  });
});

describe("groupCatalogue", () => {
  it("orders tracks and strands and leaves out retired and empty ones", () => {
    const groups = groupCatalogue(cat());
    expect(groups.map((g) => [g.track.code, g.strands.map((s) => s.code)])).toEqual([
      ["academic", ["stem", "abm"]],
      ["tvl", ["tvl_he"]],
    ]);
  });

  it("keeps a retired strand or track that still has figures", () => {
    const groups = groupCatalogue(cat(), ["gone", "legacy"]);
    expect(groups.map((g) => [g.track.code, g.strands.map((s) => s.code)])).toEqual([
      ["academic", ["stem", "abm", "gone"]],
      ["tvl", ["tvl_he"]],
      ["old", ["legacy"]],
    ]);
  });
});

describe("lookups", () => {
  it("orders every strand for report columns", () => {
    expect(orderedStrandCodes(cat())).toEqual(["stem", "abm", "gone", "tvl_he", "legacy"]);
  });
  it("falls back to the code for an unknown strand", () => {
    expect(strandLabel(cat(), "stem")).toBe("STEM");
    expect(strandLabel(cat(), "mystery")).toBe("mystery");
    expect(trackForStrand(cat(), "tvl_he")).toBe("tvl");
    expect(trackForStrand(cat(), "mystery")).toBeUndefined();
  });
});

describe("codeFromLabel", () => {
  it("makes a safe, unique code", () => {
    expect(codeFromLabel("Technical-Professional (TechPro)", [])).toBe("technical_professional_techpro");
    expect(codeFromLabel("STEM", ["stem"])).toBe("stem_2");
    expect(codeFromLabel("STEM", ["stem", "stem_2"])).toBe("stem_3");
    expect(codeFromLabel("Niño", [])).toBe("nino");
    expect(codeFromLabel("!!!", [])).toBe("item");
  });
  it("always matches the database CHECK", () => {
    for (const label of ["A & B", "  x  ", "TVL – ICT", "Ñ"]) {
      expect(codeFromLabel(label, [])).toMatch(/^[a-z0-9_]+$/);
    }
  });
});
