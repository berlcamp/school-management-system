import { supabase } from "@/lib/supabase/client";
import { escapeIlikePattern } from "@/lib/utils";

/**
 * PostgREST `or` filter for the Exam Creator keyword search.
 *
 * Most exams have no title of their own: the list shows the TOS-generated
 * title ("Filipino 8 …") and the TOS subject. Searching only the exam's
 * `title` / `version_label` therefore missed them. A filter in `or` cannot
 * reach the joined `tos` row, so the matching TOS ids are looked up first and
 * added as `tos_id.in.(…)`.
 */
export async function examKeywordFilter(keyword: string): Promise<string | null> {
  const trimmed = keyword.trim();
  if (!trimmed) return null;
  const pattern = `%${escapeIlikePattern(trimmed)}%`;

  const parts = [`title.ilike.${pattern}`, `version_label.ilike.${pattern}`];

  const { data, error } = await supabase
    .from("sms_tos")
    .select("id")
    .or(`subject_name.ilike.${pattern},title.ilike.${pattern}`)
    .limit(1000);
  if (error) {
    console.error(error);
  } else if (data && data.length > 0) {
    parts.push(`tos_id.in.(${data.map((t) => Number(t.id)).join(",")})`);
  }
  return parts.join(",");
}
