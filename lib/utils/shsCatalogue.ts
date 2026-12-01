/**
 * The SHS track & strand list (migration 241), kept by the division office in
 * `sms_shs_tracks` / `sms_shs_strands`. Pure helpers here; the fetch lives in
 * `hooks/useShsCatalogue.ts`.
 *
 * Before 241 is applied the list falls back to `lib/constants/shs.ts`, which
 * is exactly what 241 seeds, so the pages behave the same either way.
 */

import { SHS_STRANDS, SHS_TRACKS } from "@/lib/constants/shs";

export interface ShsTrackRow {
  code: string;
  label: string;
  sort_order: number;
  is_active: boolean;
}

export interface ShsStrandRow {
  code: string;
  track_code: string;
  label: string;
  sort_order: number;
  is_active: boolean;
}

export interface ShsCatalogue {
  tracks: ShsTrackRow[];
  strands: ShsStrandRow[];
}

export interface ShsTrackGroup {
  track: ShsTrackRow;
  strands: ShsStrandRow[];
}

/** The constants' list, in the shape of the tables. */
export function fallbackCatalogue(): ShsCatalogue {
  return {
    tracks: SHS_TRACKS.map((t, i) => ({
      code: t.value,
      label: t.label,
      sort_order: i + 1,
      is_active: true,
    })),
    strands: SHS_STRANDS.map((s) => ({
      code: s.code,
      track_code: s.track,
      label: s.label,
      sort_order: SHS_STRANDS.filter((x) => x.track === s.track).indexOf(s) + 1,
      is_active: true,
    })),
  };
}

const byOrder = <T extends { sort_order: number; label: string }>(a: T, b: T) =>
  a.sort_order - b.sort_order || a.label.localeCompare(b.label);

/**
 * Tracks with their strands, in display order. Retired tracks and strands are
 * left out unless `keep` names one of their strands — a strand that still has
 * figures saved against it must stay visible, or the figures would vanish.
 */
export function groupCatalogue(
  catalogue: ShsCatalogue,
  keep: Iterable<string> = []
): ShsTrackGroup[] {
  const kept = new Set(keep);
  const visible = catalogue.strands.filter((s) => s.is_active || kept.has(s.code));
  return [...catalogue.tracks]
    .sort(byOrder)
    .map((track) => ({
      track,
      strands: visible.filter((s) => s.track_code === track.code).sort(byOrder),
    }))
    .filter(
      (g) =>
        g.strands.some((s) => kept.has(s.code)) ||
        (g.track.is_active && g.strands.length > 0)
    );
}

/** Strand codes in display order (track order, then strand order). */
export function orderedStrandCodes(catalogue: ShsCatalogue): string[] {
  return groupCatalogue(catalogue, catalogue.strands.map((s) => s.code)).flatMap(
    (g) => g.strands.map((s) => s.code)
  );
}

export function strandLabel(catalogue: ShsCatalogue, code: string): string {
  return catalogue.strands.find((s) => s.code === code)?.label ?? code;
}

export function trackLabel(catalogue: ShsCatalogue, code: string): string {
  return catalogue.tracks.find((t) => t.code === code)?.label ?? code;
}

export function trackForStrand(catalogue: ShsCatalogue, code: string): string | undefined {
  return catalogue.strands.find((s) => s.code === code)?.track_code;
}

/**
 * A new code from a label: lower-case, `_` for anything else, unique among
 * `taken` (suffix _2, _3 …). Codes never change once saved, so this runs only
 * when a track or strand is added.
 */
export function codeFromLabel(label: string, taken: Iterable<string>): string {
  const base =
    label
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "item";
  const used = new Set(taken);
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}_${n}`)) n += 1;
  return `${base}_${n}`;
}
