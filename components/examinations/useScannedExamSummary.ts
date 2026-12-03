"use client";

import { supabase } from "@/lib/supabase/client";
import { useEffect, useState } from "react";

export interface ScannedExamSummary {
  /** Sections (administrations) holding at least one scanned learner. */
  sections: number;
  /** Learners whose saved result came from a scanned sheet. */
  learners: number;
}

/**
 * For each exam id, how many learners' results were saved from a scan
 * (`scan_source = 'scan'`, migration 132) and across how many sections.
 * Exams with none are absent from the map. An empty id list asks nothing.
 *
 * Two plain queries rather than an embed: an embed has to name the
 * relationship, and the live schema is known to disagree with the migration
 * files about names (see ExamList's author lookup).
 */
export function useScannedExamSummary(
  examIds: number[],
): Record<number, ScannedExamSummary> {
  const [summary, setSummary] = useState<Record<number, ScannedExamSummary>>(
    {},
  );
  const key = examIds.join(",");

  useEffect(() => {
    if (!key) {
      setSummary({});
      return;
    }
    let isMounted = true;
    (async () => {
      const ids = key.split(",").map(Number);
      const { data: results, error } = await supabase
        .from("sms_exam_results")
        .select("id, exam_id")
        .in("exam_id", ids);
      if (!isMounted) return;
      if (error || !results || results.length === 0) {
        if (error) console.error(error);
        setSummary({});
        return;
      }
      const examByResult = new Map(
        results.map((r) => [Number(r.id), Number(r.exam_id)]),
      );
      const { data: scanned, error: scannedError } = await supabase
        .from("sms_exam_result_students")
        .select("result_id")
        .eq("scan_source", "scan")
        .in("result_id", Array.from(examByResult.keys()))
        .limit(10000);
      if (!isMounted) return;
      if (scannedError) {
        console.error(scannedError);
        setSummary({});
        return;
      }
      const next: Record<number, ScannedExamSummary> = {};
      const sectionsSeen = new Set<number>();
      for (const row of scanned ?? []) {
        const resultId = Number(row.result_id);
        const examId = examByResult.get(resultId);
        if (examId == null) continue;
        const entry = (next[examId] ??= { sections: 0, learners: 0 });
        entry.learners += 1;
        if (!sectionsSeen.has(resultId)) {
          sectionsSeen.add(resultId);
          entry.sections += 1;
        }
      }
      setSummary(next);
    })();
    return () => {
      isMounted = false;
    };
  }, [key]);

  return summary;
}
