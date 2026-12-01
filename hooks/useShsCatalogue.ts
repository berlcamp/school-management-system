"use client";

import { supabase } from "@/lib/supabase/client";
import {
  ShsCatalogue,
  ShsStrandRow,
  ShsTrackRow,
  fallbackCatalogue,
  strandLabel,
  trackForStrand,
  trackLabel,
} from "@/lib/utils/shsCatalogue";
import { useCallback, useEffect, useState } from "react";

/**
 * The division's SHS track & strand list (migration 241). Falls back to
 * lib/constants/shs.ts — the list 241 seeds — when the tables are not there
 * yet, so every page keeps working before the migration is applied.
 */
export function useShsCatalogue() {
  const [catalogue, setCatalogue] = useState<ShsCatalogue>(fallbackCatalogue);
  const [loading, setLoading] = useState(true);
  // True while reading the constants because the tables do not exist yet.
  const [fromConstants, setFromConstants] = useState(false);

  const reload = useCallback(async () => {
    const [tracks, strands] = await Promise.all([
      supabase
        .from("sms_shs_tracks")
        .select("code, label, sort_order, is_active")
        .order("sort_order"),
      supabase
        .from("sms_shs_strands")
        .select("code, track_code, label, sort_order, is_active")
        .order("sort_order"),
    ]);
    if (tracks.error || strands.error) {
      // 42P01 / PGRST205: migration 241 not applied — the constants stand in.
      setCatalogue(fallbackCatalogue());
      setFromConstants(true);
    } else {
      setCatalogue({
        tracks: (tracks.data ?? []) as ShsTrackRow[],
        strands: (strands.data ?? []) as ShsStrandRow[],
      });
      setFromConstants(false);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  return {
    catalogue,
    loading,
    fromConstants,
    reload,
    strandLabel: (code: string) => strandLabel(catalogue, code),
    trackLabel: (code: string) => trackLabel(catalogue, code),
    trackForStrand: (code: string) => trackForStrand(catalogue, code),
  };
}
