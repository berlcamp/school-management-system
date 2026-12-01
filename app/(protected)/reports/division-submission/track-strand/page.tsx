"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useShsCatalogue } from "@/hooks/useShsCatalogue";
import { groupCatalogue } from "@/lib/utils/shsCatalogue";
import { useAppSelector } from "@/lib/redux/hook";
import { supabase } from "@/lib/supabase/client";
import { getCurrentSchoolYear } from "@/lib/utils/schoolYear";
import { Save, Upload } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";

const GRADE_LEVELS = [11, 12] as const;

type RowKey = `${string}|${11 | 12}`;
interface RowState {
  /** The track it was saved under; kept for a strand no longer in the list. */
  track?: string;
  strand: string;
  grade_level: 11 | 12;
  male: number;
  female: number;
}

interface Submission {
  id: number;
  status: "draft" | "submitted" | "locked";
  notes: string | null;
}

export default function Page() {
  const user = useAppSelector((state) => state.user.user);
  const params = useSearchParams();
  const syParam = params.get("sy") ?? getCurrentSchoolYear();
  const semParam = Number(params.get("sem")) || 1;

  const [sy] = useState(syParam);
  const [semester, setSemester] = useState<1 | 2>(
    semParam === 2 ? 2 : 1,
  );

  const [submission, setSubmission] = useState<Submission | null>(null);
  const [rows, setRows] = useState<Record<RowKey, RowState>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notes, setNotes] = useState("");
  // The division office's track & strand list (migration 241).
  const shs = useShsCatalogue();

  const isSchoolUser =
    !!user?.school_id &&
    user.type !== "division_admin" &&
    user.type !== "division_type";

  const loadSubmission = useCallback(async () => {
    if (!isSchoolUser || !user?.school_id) return;
    setLoading(true);
    try {
      const { data: existing, error: selErr } = await supabase
        .from("sms_division_report_submissions")
        .select("id, status, notes")
        .eq("school_id", user.school_id)
        .eq("school_year", sy)
        .eq("semester", semester)
        .eq("report_type", "track_strand")
        .maybeSingle();
      if (selErr) throw selErr;

      let header: Submission;
      if (!existing) {
        const { data: inserted, error: insErr } = await supabase
          .from("sms_division_report_submissions")
          .insert({
            school_id: user.school_id,
            school_year: sy,
            semester,
            report_type: "track_strand",
            status: "draft",
          })
          .select("id, status, notes")
          .single();
        if (insErr) throw insErr;
        header = inserted as Submission;
      } else {
        header = existing as Submission;
      }
      setSubmission(header);
      setNotes(header.notes ?? "");

      const { data: detail, error: detErr } = await supabase
        .from("sms_report_track_strand_rows")
        .select("track, strand, grade_level, male, female")
        .eq("submission_id", header.id);
      if (detErr) throw detErr;

      // Rows are created on first edit; the table renders 0/0 for the rest.
      const next = {} as Record<RowKey, RowState>;
      for (const d of (detail as RowState[]) || []) {
        const key = `${d.strand}|${d.grade_level}` as RowKey;
        next[key] = { ...d, male: Number(d.male), female: Number(d.female) };
      }
      setRows(next);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load draft");
    } finally {
      setLoading(false);
    }
  }, [isSchoolUser, user?.school_id, sy, semester]);

  useEffect(() => {
    loadSubmission();
  }, [loadSubmission]);

  const handleSave = async (newStatus: "draft" | "submitted") => {
    if (!submission) return;
    setSaving(true);
    try {
      const payload = Object.values(rows)
        .filter((r) => r.male > 0 || r.female > 0)
        .map((r) => ({
          // The strand's current track; a strand the division has since
          // removed from the list keeps the track it was saved under.
          track: shs.trackForStrand(r.strand) ?? r.track ?? "academic",
          strand: r.strand,
          grade_level: r.grade_level,
          male: Math.max(0, Math.floor(r.male)),
          female: Math.max(0, Math.floor(r.female)),
        }));

      const { error: upsertErr } = await supabase.rpc(
        "upsert_track_strand_rows",
        {
          p_submission_id: submission.id,
          p_rows: payload,
        },
      );
      if (upsertErr) throw upsertErr;

      const headerPatch: Record<string, unknown> = {
        notes: notes.trim() || null,
      };
      if (newStatus === "submitted") {
        headerPatch.status = "submitted";
        headerPatch.submitted_at = new Date().toISOString();
        if (user?.system_user_id != null) {
          headerPatch.submitted_by_user_id = user.system_user_id;
        }
      } else {
        headerPatch.status = "draft";
      }

      const { error: hdrErr } = await supabase
        .from("sms_division_report_submissions")
        .update(headerPatch)
        .eq("id", submission.id);
      if (hdrErr) throw hdrErr;

      toast.success(
        newStatus === "submitted" ? "Submitted to division." : "Draft saved.",
      );
      loadSubmission();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const totals = useMemo(() => {
    const byTrack = new Map<string, { male: number; female: number }>();
    let male = 0;
    let female = 0;
    for (const r of Object.values(rows)) {
      male += r.male;
      female += r.female;
      const tr = shs.trackForStrand(r.strand) ?? r.track ?? "academic";
      const current = byTrack.get(tr) ?? { male: 0, female: 0 };
      current.male += r.male;
      current.female += r.female;
      byTrack.set(tr, current);
    }
    return { male, female, total: male + female, byTrack };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, shs.catalogue]);

  // Tracks and their strands from the division's list. A retired strand stays
  // on the form while this submission holds figures for it.
  const groups = useMemo(() => {
    const withCounts = Object.values(rows)
      .filter((r) => r.male > 0 || r.female > 0)
      .map((r) => r.strand);
    const grouped = groupCatalogue(shs.catalogue, withCounts);
    // A saved strand the list does not know at all is shown under its saved
    // track, so its figures are never silently dropped.
    const known = new Set(shs.catalogue.strands.map((s) => s.code));
    const orphans = Object.values(rows).filter(
      (r) => (r.male > 0 || r.female > 0) && !known.has(r.strand),
    );
    if (orphans.length === 0) return grouped;
    const codes = [...new Set(orphans.map((r) => r.strand))];
    return [
      ...grouped,
      {
        track: {
          code: "__other",
          label: "Not in the division list",
          sort_order: 999,
          is_active: true,
        },
        strands: codes.map((code, i) => ({
          code,
          track_code: "__other",
          label: code,
          sort_order: i,
          is_active: false,
        })),
      },
    ];
  }, [rows, shs.catalogue]);

  const setRow = (
    strand: string,
    grade_level: 11 | 12,
    field: "male" | "female",
    value: number,
  ) =>
    setRows((prev) => ({
      ...prev,
      [`${strand}|${grade_level}`]: {
        ...(prev[`${strand}|${grade_level}` as RowKey] ?? {
          strand,
          grade_level,
          male: 0,
          female: 0,
        }),
        [field]: value,
      },
    }));

  const isLocked = submission?.status === "locked";
  const isSubmitted = submission?.status === "submitted";

  const statusBadge = () => {
    if (!submission || submission.status === "draft")
      return <Badge variant="outline">Draft</Badge>;
    if (submission.status === "submitted") return <Badge>Submitted</Badge>;
    return <Badge variant="secondary">Locked</Badge>;
  };

  if (!isSchoolUser) {
    return (
      <div className="app__content">
        <Card>
          <CardContent className="py-8 text-center">
            <p className="text-sm text-muted-foreground">
              School staff only. Division admins view aggregated data under{" "}
              <Link
                href="/division/reports/track-strand"
                className="text-primary underline"
              >
                SDO Reports → Track &amp; Strand
              </Link>
              .
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <div className="app__title">
        <Link
          href="/reports/division-submission"
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          ← Division Submissions
        </Link>
        <div className="flex items-center gap-3">
          <h1 className="app__title_text">
            Track &amp; Strand — {sy} · Sem {semester}
          </h1>
          {statusBadge()}
        </div>
        <p className="text-sm text-muted-foreground">
          Enter SHS learner counts per strand, Grade 11 and Grade 12. Leave a
          row at 0/0 if not offered. Missing a track or strand? The division
          office maintains the list.
        </p>
      </div>

      <div className="app__content space-y-4">
        <Card>
          <CardContent className="flex flex-wrap items-end gap-3 pt-6">
            <div className="flex flex-col gap-1">
              <Label className="text-xs text-muted-foreground">Semester</Label>
              <Select
                value={String(semester)}
                onValueChange={(v) => setSemester(Number(v) as 1 | 2)}
                disabled={saving}
              >
                <SelectTrigger className="h-9 w-[140px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">Sem 1</SelectItem>
                  <SelectItem value="2">Sem 2</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="ml-auto flex items-end gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleSave("draft")}
                disabled={loading || saving || isLocked}
              >
                <Save className="mr-2 h-4 w-4" />
                Save Draft
              </Button>
              <Button
                size="sm"
                onClick={() => handleSave("submitted")}
                disabled={loading || saving || isLocked}
              >
                <Upload className="mr-2 h-4 w-4" />
                {isSubmitted ? "Re-submit" : "Submit"}
              </Button>
            </div>
          </CardContent>
        </Card>

        {groups.map(({ track, strands: strandsInTrack }) => {
          const trackTotal = totals.byTrack.get(track.code) ?? {
            male: 0,
            female: 0,
          };
          return (
            <Card key={track.code}>
              <CardHeader>
                <CardTitle className="text-base">
                  {track.code === "__other"
                    ? track.label
                    : `${track.label} track`}
                </CardTitle>
                <CardDescription>
                  M/F counts by strand and grade level.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {loading || shs.loading ? (
                  <Skeleton className="h-20 w-full" />
                ) : (
                  <div className="app__table_shell">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Strand</TableHead>
                          <TableHead>Grade</TableHead>
                          <TableHead className="text-right w-[120px]">
                            Male
                          </TableHead>
                          <TableHead className="text-right w-[120px]">
                            Female
                          </TableHead>
                          <TableHead className="text-right w-[100px]">
                            Total
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {strandsInTrack.map((s) =>
                          GRADE_LEVELS.map((gl) => {
                            const r = rows[
                              `${s.code}|${gl}` as RowKey
                            ] ?? {
                              strand: s.code,
                              grade_level: gl,
                              male: 0,
                              female: 0,
                            };
                            const total = r.male + r.female;
                            return (
                              <TableRow key={`${s.code}-${gl}`}>
                                <TableCell className="font-medium">
                                  {s.label}
                                  {!s.is_active && (
                                    <Badge variant="outline" className="ml-2 text-[10px]">
                                      Retired
                                    </Badge>
                                  )}
                                </TableCell>
                                <TableCell>G{gl}</TableCell>
                                <TableCell className="text-right">
                                  <Input
                                    type="number"
                                    min={0}
                                    className="ml-auto h-9 w-[90px] text-right"
                                    value={r.male === 0 ? "" : r.male}
                                    placeholder="0"
                                    disabled={isLocked}
                                    onChange={(e) =>
                                      setRow(
                                        s.code,
                                        gl,
                                        "male",
                                        Number(e.target.value) || 0,
                                      )
                                    }
                                  />
                                </TableCell>
                                <TableCell className="text-right">
                                  <Input
                                    type="number"
                                    min={0}
                                    className="ml-auto h-9 w-[90px] text-right"
                                    value={r.female === 0 ? "" : r.female}
                                    placeholder="0"
                                    disabled={isLocked}
                                    onChange={(e) =>
                                      setRow(
                                        s.code,
                                        gl,
                                        "female",
                                        Number(e.target.value) || 0,
                                      )
                                    }
                                  />
                                </TableCell>
                                <TableCell className="text-right font-medium">
                                  {total}
                                </TableCell>
                              </TableRow>
                            );
                          }),
                        )}
                        <TableRow className="border-t-2 font-semibold bg-muted/30">
                          <TableCell colSpan={2}>
                            {track.label} subtotal
                          </TableCell>
                          <TableCell className="text-right">
                            {trackTotal.male}
                          </TableCell>
                          <TableCell className="text-right">
                            {trackTotal.female}
                          </TableCell>
                          <TableCell className="text-right">
                            {trackTotal.male + trackTotal.female}
                          </TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}

        <Card>
          <CardContent className="flex flex-wrap items-center gap-6 pt-6">
            <div>
              <div className="text-xs uppercase text-muted-foreground">
                Total SHS (this semester)
              </div>
              <div className="text-xl font-semibold">
                {totals.total}{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  ({totals.male}M / {totals.female}F)
                </span>
              </div>
            </div>
            <div className="ml-auto min-w-[240px]">
              <Label className="text-xs text-muted-foreground">Notes</Label>
              <Input
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={isLocked}
                placeholder="Any context for division reviewer…"
              />
            </div>
          </CardContent>
        </Card>

        <div className="text-xs text-muted-foreground">
          Tracks:{" "}
          {groups
            .filter((g) => g.track.code !== "__other")
            .map((g) => g.track.label)
            .join(" · ")}
        </div>
      </div>
    </div>
  );
}
