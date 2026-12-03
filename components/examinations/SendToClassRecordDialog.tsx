"use client";

/**
 * Preview and send a section's exam scores into the teacher's Class Record
 * (lib/utils/examToClassRecord.ts). Nothing is written until Send.
 */

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSchoolSettings } from "@/hooks/useSchoolSettings";
import { useAppSelector } from "@/lib/redux/hook";
import {
  EXAM_COLUMNS,
  examColumnFor,
  findClassRecords,
  loadColumnState,
  pickRecord,
  planTransfer,
  sendToClassRecord,
  teacherCoversTerm,
  type ClassRecordTarget,
  type ExamColumn,
  type ExamScoreIn,
  type TransferPlan,
} from "@/lib/utils/examToClassRecord";
import { getCurrentSchoolYear, getGradingPeriodLabel } from "@/lib/utils/schoolYear";
import { Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { ExamNotice } from "./ExamNotice";

export interface ClassRecordLink {
  examType: string;
  gradingPeriod: number;
  /** The TOS's subject; null for a division TOS. */
  subjectId: number | null;
  subjectName: string;
}

export function SendToClassRecordDialog({
  open,
  onOpenChange,
  link,
  sectionId,
  sectionName,
  schoolYear,
  scores,
  maxPoints,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  link: ClassRecordLink;
  sectionId: number;
  sectionName: string;
  schoolYear: string;
  scores: ExamScoreIn[];
  maxPoints: number;
}) {
  const user = useAppSelector((state) => state.user.user);
  const teacherId = user?.system_user_id ?? null;
  const { settings, isLoading: settingsLoading } = useSchoolSettings(open, user?.school_id);

  const [records, setRecords] = useState<ClassRecordTarget[] | null>(null);
  const [recordId, setRecordId] = useState<number | null>(null);
  const [column, setColumn] = useState<ExamColumn | null>(null);
  const [plan, setPlan] = useState<TransferPlan | null>(null);
  const [notCovered, setNotCovered] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const termLabel = getGradingPeriodLabel(schoolYear, link.gradingPeriod);
  const yearLocked =
    schoolYear !== getCurrentSchoolYear() && !settings.allow_edit_previous_school_year;

  // Records for this section and term.
  useEffect(() => {
    if (!open || teacherId == null) return;
    let live = true;
    setRecords(null);
    setPlan(null);
    setError(null);
    setColumn(examColumnFor(link.examType));
    findClassRecords({
      teacherId: Number(teacherId),
      sectionId,
      schoolYear,
      gradingPeriod: link.gradingPeriod,
      subjectId: link.subjectId,
    })
      .then((found) => {
        if (!live) return;
        setRecords(found);
        setRecordId(pickRecord(found, link.subjectName)?.recordId ?? null);
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [open, teacherId, sectionId, schoolYear, link]);

  const record = useMemo(
    () => records?.find((r) => r.recordId === recordId) ?? null,
    [records, recordId],
  );
  const target = record?.columns.find((c) => c.label === column) ?? null;

  // Preview for the chosen record and column.
  useEffect(() => {
    if (!open || !record || !target || teacherId == null) {
      setPlan(null);
      return;
    }
    let live = true;
    setLoading(true);
    setPlan(null);
    setNotCovered(false);
    Promise.all([
      teacherCoversTerm({
        teacherId: Number(teacherId),
        subjectId: record.subjectId,
        sectionId,
        schoolYear,
        gradingPeriod: link.gradingPeriod,
      }),
      loadColumnState({
        itemId: target.itemId,
        subjectId: record.subjectId,
        sectionId,
        schoolYear,
        gradingPeriod: link.gradingPeriod,
      }),
    ])
      .then(([covers, state]) => {
        if (!live) return;
        setNotCovered(!covers);
        setPlan(
          planTransfer({
            scores,
            maxPoints,
            hps: target.maxScore,
            existing: state.existing,
            carried: state.carried,
          }),
        );
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [open, record, target, teacherId, sectionId, schoolYear, link.gradingPeriod, scores, maxPoints]);

  const counts = useMemo(() => {
    const c = { new: 0, replace: 0, same: 0, carried: 0 };
    for (const r of plan?.rows ?? []) c[r.status] += 1;
    return c;
  }, [plan]);
  const replaced = plan?.rows.filter((r) => r.status === "replace") ?? [];

  const blockReason = yearLocked
    ? `Class records for ${schoolYear} are locked. Ask the school head to allow editing the previous school year.`
    : notCovered
      ? `Your schedule does not cover ${termLabel} of ${record?.subjectName ?? "this subject"}, so its class record is view-only for you.`
      : plan && plan.blockedBy.length > 0
        ? `${plan.blockedBy.length} learner(s) who did not take this exam already have a ${column} score above ${maxPoints}, the exam's total. Lower or clear those scores in the class record first.`
        : null;

  const canSend =
    !!plan && !!record && !!target && !blockReason && !loading && !sending && !settingsLoading &&
    (plan.writes.length > 0 || plan.hpsTo !== plan.hpsFrom);

  const handleSend = async () => {
    if (!plan || !record || !target || !canSend) return;
    setSending(true);
    try {
      const outcome = await sendToClassRecord({ record, itemId: target.itemId, plan });
      const where = `${record.subjectName} · ${termLabel} · ${column}`;
      if (outcome.postError) {
        toast.error(
          `Sent ${outcome.written} score(s) to ${where}, but posting the grades failed: ${outcome.postError}. Open the class record and click Post Grades.`,
        );
      } else {
        toast.success(
          `Sent ${outcome.written} score(s) to ${where}.${
            outcome.posted ? " Grades posted." : " Grades not posted (this record was unposted)."
          }`,
        );
      }
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !sending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Send scores to Class Record</DialogTitle>
          <DialogDescription>
            {sectionName} · {termLabel}. Each learner&apos;s exam score goes into the
            Examinations column you choose. Learners without a result here are left
            as they are.
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <ExamNotice tone="warn">{error}</ExamNotice>
        ) : records === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Looking for your class record…
          </p>
        ) : records.length === 0 ? (
          <ExamNotice tone="warn" title="No class record to send to yet">
            You have no class record for {sectionName}, {termLabel}
            {link.subjectId != null ? ` in ${link.subjectName}` : ""}. Open Class Record
            for this subject and term once, then send the scores.
          </ExamNotice>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="cr-record" className="text-xs font-medium">
                  Class record
                </Label>
                <Select
                  value={recordId != null ? String(recordId) : undefined}
                  onValueChange={(v) => setRecordId(Number(v))}
                  disabled={records.length === 1}
                >
                  <SelectTrigger id="cr-record" className="h-9">
                    <SelectValue placeholder="Choose the subject" />
                  </SelectTrigger>
                  <SelectContent>
                    {records.map((r) => (
                      <SelectItem key={r.recordId} value={String(r.recordId)}>
                        {r.subjectName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cr-column" className="text-xs font-medium">
                  Examinations column
                </Label>
                <Select
                  value={column ?? undefined}
                  onValueChange={(v) => setColumn(v as ExamColumn)}
                >
                  <SelectTrigger id="cr-column" className="h-9">
                    <SelectValue placeholder="Choose ST1, ST2 or TE" />
                  </SelectTrigger>
                  <SelectContent>
                    {EXAM_COLUMNS.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {record && column && !target && (
              <ExamNotice tone="warn">
                This class record has no {column} column.
              </ExamNotice>
            )}

            {loading && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Comparing with the class record…
              </p>
            )}

            {plan && !loading && (
              <div className="space-y-2 rounded-md border bg-muted/30 p-3 text-sm">
                <ul className="space-y-0.5">
                  <li>
                    <span className="font-semibold tabular-nums">{counts.new}</span> new score
                    {counts.new === 1 ? "" : "s"}
                  </li>
                  <li>
                    <span className="font-semibold tabular-nums">{counts.replace}</span>{" "}
                    replace{counts.replace === 1 ? "s a" : ""} score
                    {counts.replace === 1 ? "" : "s"} already in {column}
                  </li>
                  {counts.same > 0 && (
                    <li className="text-muted-foreground">
                      {counts.same} already match{counts.same === 1 ? "es" : ""}
                    </li>
                  )}
                  {counts.carried > 0 && (
                    <li className="text-muted-foreground">
                      {counts.carried} skipped — grade carried over from another school
                    </li>
                  )}
                  {plan.hpsTo !== plan.hpsFrom && (
                    <li>
                      {column}&apos;s highest possible score changes from{" "}
                      <span className="tabular-nums">{plan.hpsFrom}</span> to{" "}
                      <span className="font-semibold tabular-nums">{plan.hpsTo}</span>, the
                      exam&apos;s total.
                    </li>
                  )}
                </ul>
                {replaced.length > 0 && (
                  <div className="max-h-40 overflow-y-auto border-t pt-2 text-xs">
                    {replaced.map((r) => (
                      <div key={r.studentId} className="flex justify-between gap-4">
                        <span>{r.name}</span>
                        <span className="tabular-nums">
                          {r.previous} → {r.score}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {blockReason && <ExamNotice tone="warn">{blockReason}</ExamNotice>}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={sending}>
            Cancel
          </Button>
          <Button variant="green" onClick={handleSend} disabled={!canSend}>
            {sending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            Send to Class Record
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
