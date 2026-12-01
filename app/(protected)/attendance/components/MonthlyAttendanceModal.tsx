"use client";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LearnerSexGroupRow } from "@/components/LearnerSexGroupHeader";
import { SchoolCalendarNotice } from "@/components/SchoolCalendarNotice";
import { useSchoolSettings } from "@/hooks/useSchoolSettings";
import { useUpsertQueue } from "@/hooks/useUpsertQueue";
import { isNetworkError } from "@/lib/offline/db";
import { NewUpsert, listUpserts } from "@/lib/offline/upsertQueue";
import { useAppSelector } from "@/lib/redux/hook";
import { supabase } from "@/lib/supabase/client";
import {
  countSchoolDays,
  describeDay,
  fetchSchoolCalendar,
  getCalendarDaysInMonth,
  isCalendarUnset,
  isNonClassDay,
  ResolvedDay,
  SchoolCalendarDay,
} from "@/lib/utils/schoolCalendar";
import { groupLearnersBySex } from "@/lib/utils/learnerSex";
import { getCurrentSchoolYear } from "@/lib/utils/schoolYear";
import { Student } from "@/types";
import { Loader2, WifiOff } from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ENROLLED_LIFECYCLE_STATUSES } from "@/lib/constants/enrollment";

interface MonthlyAttendanceModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sectionId: string;
  sectionName: string;
  gradeLevel: number;
  schoolId: string | null;
  schoolYear: string;
  month: string; // "YYYY-MM"
}

interface CellData {
  am: boolean;
  pm: boolean;
}

type AttendanceGrid = Record<string, CellData>; // key: "studentId:YYYY-MM-DD"

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function gridKey(studentId: string, date: string): string {
  return `${studentId}:${date}`;
}

const ATTENDANCE_TABLE = "sms_attendance";
const ATTENDANCE_CONFLICT = "student_id,section_id,date";

interface AttendanceRow {
  student_id: string;
  section_id: string;
  school_id: string | null;
  school_year: string;
  date: string;
  am_present: boolean | null;
  pm_present: boolean | null;
  recorded_by: number | null;
}

/** An attendance row as an offline queue entry (ids, date and flags only). */
function toQueued(row: AttendanceRow): NewUpsert {
  return {
    table: ATTENDANCE_TABLE,
    onConflict: ATTENDANCE_CONFLICT,
    scope: String(row.section_id),
    rowKey: `${row.section_id}:${row.student_id}:${row.date}`,
    row: { ...row },
    label: `Attendance on ${row.date}`,
  };
}

/** Shaded, non-interactive cell standing in for a session with no class. */
function ClosedCell({ title, last }: { title: string; last?: boolean }) {
  return (
    <td
      title={title}
      className={`${
        last ? "border-r border-border" : "border-r border-border/50"
      } bg-muted/60 px-0.5 py-1.5 text-center w-8 min-w-8 text-[10px] text-muted-foreground select-none`}
    >
      –
    </td>
  );
}

// Memoized row component for performance
const StudentRow = React.memo(function StudentRow({
  student,
  index,
  days,
  grid,
  canEdit,
  savingKeys,
  pendingKeys,
  onToggle,
}: {
  student: Student;
  index: number;
  days: ResolvedDay[];
  grid: AttendanceGrid;
  canEdit: boolean;
  savingKeys: Set<string>;
  /** Cells kept on this device while offline, not yet sent. */
  pendingKeys: Set<string>;
  onToggle: (studentId: string, date: string, period: "am" | "pm") => void;
}) {
  // Only sessions the school actually held can be counted, present or absent.
  let total = 0;
  days.forEach((day) => {
    const cell = grid[gridKey(student.id, day.date)];
    if (day.am && (cell?.am ?? true)) total += 0.5;
    if (day.pm && (cell?.pm ?? true)) total += 0.5;
  });

  return (
    <tr className="border-b border-border hover:bg-muted/30 transition-colors">
      <td className="sticky left-0 z-10 bg-background border-r border-border px-2 py-1.5 text-center text-xs font-medium w-10 min-w-10">
        {index + 1}
      </td>
      <td className="sticky left-10 z-10 bg-background border-r border-border px-2 py-1.5 text-xs min-w-[180px] max-w-[180px] truncate">
        {student.last_name}, {student.first_name} {student.middle_name ? student.middle_name.charAt(0) + "." : ""} {student.suffix || ""}
      </td>
      {days.map((day) => {
        const key = gridKey(student.id, day.date);
        const cell = grid[key];
        const isSaving = savingKeys.has(key);
        const pending = pendingKeys.has(key)
          ? " bg-amber-50"
          : "";
        const pendingTitle = pending
          ? "Kept on this device — not yet sent to the server."
          : undefined;
        const closedLabel = describeDay(day);
        return (
          <React.Fragment key={day.date}>
            {day.am ? (
              <td
                title={pendingTitle}
                className={`border-r border-border/50 px-0.5 py-1.5 text-center w-8 min-w-8${pending}`}
              >
                {isSaving ? (
                  <div className="flex justify-center">
                    <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                  </div>
                ) : (
                  <Checkbox
                    checked={!(cell?.am ?? true)}
                    disabled={!canEdit}
                    onChange={() => onToggle(student.id, day.date, "am")}
                    className="h-4 w-4 mx-auto cursor-pointer accent-emerald-600"
                  />
                )}
              </td>
            ) : (
              <ClosedCell title={closedLabel} />
            )}
            {day.pm ? (
              <td
                title={pendingTitle}
                className={`border-r border-border px-0.5 py-1.5 text-center w-8 min-w-8${pending}`}
              >
                {isSaving ? (
                  <div className="flex justify-center">
                    <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                  </div>
                ) : (
                  <Checkbox
                    checked={!(cell?.pm ?? true)}
                    disabled={!canEdit}
                    onChange={() => onToggle(student.id, day.date, "pm")}
                    className="h-4 w-4 mx-auto cursor-pointer accent-emerald-600"
                  />
                )}
              </td>
            ) : (
              <ClosedCell title={closedLabel} last />
            )}
          </React.Fragment>
        );
      })}
      <td className="sticky right-0 z-10 bg-background border-l border-border px-2 py-1.5 text-center text-xs font-semibold min-w-14">
        {total % 1 === 0 ? total : total.toFixed(1)}
      </td>
    </tr>
  );
});

export function MonthlyAttendanceModal({
  open,
  onOpenChange,
  sectionId,
  sectionName,
  gradeLevel,
  schoolId,
  schoolYear,
  month,
}: MonthlyAttendanceModalProps) {
  const [students, setStudents] = useState<Student[]>([]);
  const [grid, setGrid] = useState<AttendanceGrid>({});
  const [calendar, setCalendar] = useState<SchoolCalendarDay[]>([]);
  const [loading, setLoading] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [savingKeys, setSavingKeys] = useState<Set<string>>(new Set());
  const user = useAppSelector((state) => state.user.user);
  const isMounted = useRef(true);

  // Offline queue: a change that cannot reach the server is kept on this
  // device and sent when the connection returns (lib/offline/upsertQueue.ts).
  const ownerId = user?.id ?? null;
  const queue = useUpsertQueue(ownerId, ATTENDANCE_TABLE, {
    onRefused: (entry, message) => {
      toast.error(`An attendance change kept offline was not saved: ${message}`);
      if (entry.scope === String(sectionId) && isMounted.current) fetchData();
    },
  });
  const pendingKeys = useMemo(
    () =>
      new Set(
        queue.queued
          .filter((q) => q.scope === String(sectionId))
          .map((q) => gridKey(String(q.row.student_id), String(q.row.date)))
      ),
    [queue.queued, sectionId]
  );
  const failedHere = queue.failed.filter((f) => f.scope === String(sectionId));

  const isPreviousYear = schoolYear !== getCurrentSchoolYear();
  const { settings, isLoading: settingsLoading } = useSchoolSettings(true, user?.school_id);
  const yearLocked = isPreviousYear && !settings.allow_edit_previous_school_year;

  // Columns include the closed days so an adviser can see *why* a day is
  // shaded rather than finding it silently missing from the month.
  const days = useMemo(() => getCalendarDaysInMonth(month, calendar), [month, calendar]);
  const schoolDayCount = useMemo(() => countSchoolDays(days), [days]);
  const closedDayCount = useMemo(
    () => days.filter(isNonClassDay).length,
    [days]
  );

  const [parsedYear, parsedMonth] = useMemo(() => {
    const parts = month.split("-").map(Number);
    return [parts[0], parts[1]];
  }, [month]);

  const gradeLevelLabel = gradeLevel === -1 ? "SNED" : gradeLevel === 0 ? "Kinder" : `Grade ${gradeLevel}`;
  const monthLabel = `${MONTH_NAMES[parsedMonth - 1]} ${parsedYear}`;

  useEffect(() => {
    isMounted.current = true;
    return () => { isMounted.current = false; };
  }, []);

  useEffect(() => {
    if (!open) return;
    fetchData();
  }, [open, sectionId, schoolYear, month]);

  const fetchData = async () => {
    setLoading(true);
    try {
      // The calendar decides which columns exist at all, so load it first and
      // independently of the roster — a section with no enrolees yet still has
      // a correct school-day count.
      const calendarRows = await fetchSchoolCalendar(schoolId, schoolYear);
      if (isMounted.current) setCalendar(calendarRows);

      // Fetch enrolled students
      const { data: enrollments } = await supabase
        .from("sms_enrollments")
        .select("student_id")
        .eq("section_id", sectionId)
        .eq("school_year", schoolYear)
        .eq("status", "approved")
        // `status` is the approval workflow; `enrollment_status` is the
        // lifecycle. The grid is who the adviser marks present today, so a
        // learner already released to another school or dropped is off it.
        // Their attendance ALREADY SAVED is untouched — nothing is deleted,
        // and SF2 reads `sms_attendance` by date, so the months they did
        // attend still print.
        .in("enrollment_status", ENROLLED_LIFECYCLE_STATUSES);

      if (!enrollments || enrollments.length === 0) {
        if (isMounted.current) {
          setStudents([]);
          setGrid({});
        }
        return;
      }

      const studentIds = enrollments.map((e) => e.student_id);
      const { data: studentList } = await supabase
        .from("sms_students")
        .select("*")
        .in("id", studentIds)
        .order("last_name")
        .order("first_name");

      if (!studentList) {
        if (isMounted.current) {
          setStudents([]);
          setGrid({});
        }
        return;
      }

      // Fetch attendance for the month
      const mm = String(parsedMonth).padStart(2, "0");
      const daysInMonth = new Date(parsedYear, parsedMonth, 0).getDate();
      const startDate = `${parsedYear}-${mm}-01`;
      const endDate = `${parsedYear}-${mm}-${String(daysInMonth).padStart(2, "0")}`;

      const { data: attendanceData } = await supabase
        .from("sms_attendance")
        .select("student_id, date, am_present, pm_present")
        .eq("section_id", sectionId)
        .gte("date", startDate)
        .lte("date", endDate);

      const newGrid: AttendanceGrid = {};
      if (attendanceData) {
        attendanceData.forEach((a) => {
          const key = gridKey(String(a.student_id), a.date);
          newGrid[key] = {
            am: a.am_present ?? false,
            pm: a.pm_present ?? false,
          };
        });
      }

      // Changes kept offline and not yet sent are shown over the server's.
      if (ownerId) {
        try {
          const queued = await listUpserts(ownerId, ATTENDANCE_TABLE);
          queued
            .filter((q) => q.scope === String(sectionId))
            .forEach((q) => {
              newGrid[gridKey(String(q.row.student_id), String(q.row.date))] = {
                am: (q.row.am_present as boolean | null) ?? false,
                pm: (q.row.pm_present as boolean | null) ?? false,
              };
            });
        } catch {
          // Storage blocked: nothing can have been queued.
        }
      }

      // Check section adviser permission
      const { data: sectionData } = await supabase
        .from("sms_sections")
        .select("section_adviser_id")
        .eq("id", sectionId)
        .single();

      if (isMounted.current) {
        setStudents(studentList);
        setGrid(newGrid);
        setCanEdit(sectionData?.section_adviser_id === user?.system_user_id);
      }
    } catch (err) {
      console.error("Error fetching attendance data:", err);
      toast.error("Failed to load attendance data");
    } finally {
      if (isMounted.current) setLoading(false);
    }
  };

  const saveCell = useCallback(
    async (
      studentId: string,
      date: string,
      am: boolean | null,
      pm: boolean | null,
      previous: CellData | undefined
    ) => {
      const key = gridKey(studentId, date);
      const row: AttendanceRow = {
        student_id: studentId,
        section_id: sectionId,
        school_id: schoolId,
        school_year: schoolYear,
        date,
        am_present: am,
        pm_present: pm,
        recorded_by: user?.system_user_id ?? null,
      };
      setSavingKeys((prev) => new Set(prev).add(key));
      try {
        // Offline, or older changes still waiting: queue behind them, so a
        // late-arriving older value can never overwrite this one.
        if (queue.offline || queue.queued.length > 0) {
          if (await queue.enqueue([toQueued(row)], { lost: queue.offline })) return;
          throw new Error("This browser cannot keep changes offline.");
        }
        const { error } = await supabase
          .from(ATTENDANCE_TABLE)
          .upsert(row, { onConflict: ATTENDANCE_CONFLICT, ignoreDuplicates: false });
        if (error && isNetworkError(error)) {
          if (await queue.enqueue([toQueued(row)], { lost: true })) return;
          throw new Error("You are offline and this browser cannot keep changes.");
        }
        if (error) throw error;
      } catch (err) {
        console.error("Auto-save error:", err);
        toast.error(
          err instanceof Error && !("code" in err)
            ? `${err.message} The change was not saved.`
            : "Failed to save. Please try again."
        );
        // Put the cell back to what it was before the click.
        setGrid((prev) => {
          const next = { ...prev };
          if (previous) next[key] = previous;
          else delete next[key];
          return next;
        });
      } finally {
        setSavingKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [sectionId, schoolId, schoolYear, user?.system_user_id, queue]
  );

  const dayIndex = useMemo(
    () => new Map(days.map((day) => [day.date, day])),
    [days]
  );

  const handleToggle = useCallback(
    (studentId: string, date: string, period: "am" | "pm") => {
      const day = dayIndex.get(date);
      if (!day || !day[period]) return; // no class that session — nothing to record

      setGrid((prev) => {
        const key = gridKey(studentId, date);
        const current = prev[key] ?? { am: true, pm: true };
        const updated = {
          ...current,
          [period]: !current[period],
        };
        const next = { ...prev, [key]: updated };

        // A session that was never held stays NULL — "not recorded" rather than
        // a false absence, so a raw reader of the column is not misled.
        saveCell(
          studentId,
          date,
          day.am ? updated.am : null,
          day.pm ? updated.pm : null,
          prev[key]
        );

        return next;
      });
    },
    [saveCell, dayIndex]
  );

  const handleMarkAllPresent = useCallback(async () => {
    if (!canEdit || yearLocked) return;

    // Holidays get no row at all — the day was never held, so there is nothing
    // to mark present.
    const openDays = days.filter((day) => day.am || day.pm);

    setGrid((prev) => {
      const next = { ...prev };
      students.forEach((student) => {
        openDays.forEach((day) => {
          const key = gridKey(student.id, day.date);
          next[key] = { am: true, pm: true };
        });
      });
      return next;
    });

    // Batch save all cells
    const entries: AttendanceRow[] = students.flatMap((student) =>
      openDays.map((day) => ({
        student_id: student.id,
        section_id: sectionId,
        school_id: schoolId,
        school_year: schoolYear,
        date: day.date,
        am_present: day.am ? true : null,
        pm_present: day.pm ? true : null,
        recorded_by: user?.system_user_id ?? null,
      }))
    );

    const keep = async (rows: AttendanceRow[], lost: boolean) => {
      if (await queue.enqueue(rows.map(toQueued), { lost })) {
        toast.success(
          lost
            ? "All marked present. You are offline: the changes are kept on this device and sent when the connection returns."
            : "All students marked present for the month"
        );
      } else {
        toast.error("This browser cannot keep changes offline. Nothing was saved.");
        fetchData();
      }
    };
    if (queue.offline || queue.queued.length > 0) {
      await keep(entries, queue.offline);
      return;
    }

    // Upsert in batches of 500
    const batchSize = 500;
    let hasError = false;
    for (let i = 0; i < entries.length; i += batchSize) {
      const batch = entries.slice(i, i + batchSize);
      const { error } = await supabase.from(ATTENDANCE_TABLE).upsert(batch, {
        onConflict: ATTENDANCE_CONFLICT,
        ignoreDuplicates: false,
      });
      if (error && isNetworkError(error)) {
        // The batches already sent are saved; keep the rest.
        await keep(entries.slice(i), true);
        return;
      }
      if (error) {
        console.error("Batch save error:", error);
        hasError = true;
        break;
      }
    }

    if (hasError) {
      toast.error("Failed to mark all present. Please try again.");
      fetchData(); // Re-fetch to get correct state
    } else {
      toast.success("All students marked present for the month");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit, yearLocked, students, days, sectionId, schoolId, schoolYear, user?.system_user_id, queue]);

  const effectiveCanEdit = canEdit && !yearLocked && !settingsLoading;
  const isSaving = savingKeys.size > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="!max-w-none !w-[calc(100vw-2rem)] !h-[calc(100vh-2rem)] !translate-x-[-50%] !translate-y-[-50%] flex flex-col p-0 gap-0"
      >
        {/* Header */}
        <DialogHeader className="px-4 py-3 border-b border-border flex-shrink-0">
          <div className="flex items-center justify-between pr-8">
            <DialogTitle className="text-base">
              {gradeLevelLabel} - {sectionName} | {monthLabel}
            </DialogTitle>
            <div className="flex items-center gap-3">
              {isSaving && (
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Saving...
                </span>
              )}
              {yearLocked && (
                <span className="text-xs text-orange-600">
                  Previous year locked
                </span>
              )}
            </div>
          </div>
          {effectiveCanEdit && queue.offline && (
            <div className="mt-2 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                <strong>You are offline.</strong>{" "}
                {queue.storageOk
                  ? "Keep marking attendance: changes are kept on this device and sent automatically when the connection returns. Do not clear this browser's data before they are sent."
                  : "This browser cannot keep changes offline (its storage is blocked), so changes made now will not be saved. Wait for the connection to return."}
                {pendingKeys.size > 0 && (
                  <>
                    {" "}
                    <strong>
                      {pendingKeys.size} day{pendingKeys.size === 1 ? "" : "s"}
                    </strong>{" "}
                    waiting to be sent.
                  </>
                )}
              </span>
            </div>
          )}
          {!queue.offline && queue.queued.length > 0 && (
            <div className="mt-2 flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
              Sending {queue.queued.length} attendance change
              {queue.queued.length === 1 ? "" : "s"} kept while offline…
            </div>
          )}
          {failedHere.length > 0 && (
            <div className="mt-2 space-y-1 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">
              <p className="font-semibold">
                {failedHere.length} attendance change
                {failedHere.length === 1 ? "" : "s"} kept offline could not be
                saved. Mark {failedHere.length === 1 ? "it" : "them"} again if
                still needed.
              </p>
              {failedHere.map((f) => {
                const learner = students.find(
                  (st) => String(st.id) === String(f.row.student_id)
                );
                return (
                  <div key={f.key} className="flex items-center gap-2">
                    <span>
                      {learner
                        ? `${learner.last_name}, ${learner.first_name}`
                        : "A learner"}{" "}
                      · {String(f.row.date)} — {f.message}
                    </span>
                    <button
                      type="button"
                      className="ml-auto underline"
                      onClick={() => queue.dismiss(f.key)}
                    >
                      Dismiss
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          <div className="flex items-center gap-4 text-xs text-muted-foreground mt-1">
            <span>Unchecked = Present (0.5 per period) | Checked = Absent | AM + PM = 1.0 day</span>
            <span>|</span>
            <span>
              {students.length} students |{" "}
              {schoolDayCount % 1 === 0 ? schoolDayCount : schoolDayCount.toFixed(1)} school days
              {closedDayCount > 0 && ` (${closedDayCount} shaded — no classes)`}
            </span>
          </div>
        </DialogHeader>

        {/* The grid's own day count is only as good as the calendar behind it,
            and an unset one is indistinguishable from a working one at a glance. */}
        {!loading && isCalendarUnset(calendar) && (
          <div className="px-4 pt-3">
            <SchoolCalendarNotice schoolYear={schoolYear} />
          </div>
        )}

        {/* Grid */}
        <div className="flex-1 overflow-auto min-h-0">
          {loading ? (
            <div className="flex items-center justify-center h-full">
              <div className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin" />
                Loading attendance data...
              </div>
            </div>
          ) : students.length === 0 ? (
            <div className="flex items-center justify-center h-full text-muted-foreground">
              No enrolled students in this section.
            </div>
          ) : (
            <table className="border-collapse w-max min-w-full">
              <thead className="sticky top-0 z-30">
                {/* Day numbers row */}
                <tr className="bg-muted border-b border-border">
                  <th className="sticky left-0 z-40 bg-muted border-r border-border px-2 py-1 text-xs font-medium w-10 min-w-10">
                    #
                  </th>
                  <th className="sticky left-10 z-40 bg-muted border-r border-border px-2 py-1 text-xs font-medium text-left min-w-[180px]">
                    Student Name
                  </th>
                  {days.map((day) => {
                    const dayNum = parseInt(day.date.split("-")[2]);
                    const dow = new Date(
                      parseInt(day.date.split("-")[0]),
                      parseInt(day.date.split("-")[1]) - 1,
                      dayNum
                    ).getDay();
                    const dayNames = ["Su", "M", "T", "W", "Th", "F", "Sa"];
                    const closed = isNonClassDay(day);
                    return (
                      <th
                        key={day.date}
                        colSpan={2}
                        title={describeDay(day)}
                        className={`border-r border-border px-0 py-1 text-center text-[10px] font-medium min-w-16 ${
                          closed ? "bg-muted-foreground/15 text-muted-foreground" : ""
                        }`}
                      >
                        <div className="font-semibold">{dayNum}</div>
                        <div className="text-muted-foreground">{dayNames[dow]}</div>
                      </th>
                    );
                  })}
                  <th className="sticky right-0 z-40 bg-muted border-l border-border px-2 py-1 text-xs font-medium min-w-14">
                    Total
                  </th>
                </tr>
                {/* AM/PM sub-header row */}
                <tr className="bg-muted/80 border-b border-border">
                  <th className="sticky left-0 z-40 bg-muted/80 border-r border-border" />
                  <th className="sticky left-10 z-40 bg-muted/80 border-r border-border" />
                  {days.map((day) => (
                    <React.Fragment key={day.date}>
                      <th
                        className={`border-r border-border/50 px-0 py-0.5 text-[9px] text-center font-medium w-8 min-w-8 ${
                          day.am ? "text-blue-600" : "bg-muted-foreground/15 text-muted-foreground"
                        }`}
                      >
                        AM
                      </th>
                      <th
                        className={`border-r border-border px-0 py-0.5 text-[9px] text-center font-medium w-8 min-w-8 ${
                          day.pm ? "text-orange-600" : "bg-muted-foreground/15 text-muted-foreground"
                        }`}
                      >
                        PM
                      </th>
                    </React.Fragment>
                  ))}
                  <th className="sticky right-0 z-40 bg-muted/80 border-l border-border px-2 py-0.5 text-[9px] font-medium">
                    Days
                  </th>
                </tr>
              </thead>
              <tbody>
                {/* MALE block first, then FEMALE, numbered from 1 in each —
                    the SF2 layout this grid feeds. */}
                {groupLearnersBySex(students, (s) => s.gender)
                  .filter((g) => g.rows.length > 0)
                  .map((group) => (
                    <React.Fragment key={group.key}>
                      <LearnerSexGroupRow
                        label={group.label}
                        count={group.rows.length}
                        colSpan={days.length * 2 + 3}
                      />
                      {group.rows.map((student, idx) => (
                        <StudentRow
                          key={student.id}
                          student={student}
                          index={idx}
                          days={days}
                          grid={grid}
                          canEdit={effectiveCanEdit}
                          savingKeys={savingKeys}
                          pendingKeys={pendingKeys}
                          onToggle={handleToggle}
                        />
                      ))}
                    </React.Fragment>
                  ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer */}
        {effectiveCanEdit && students.length > 0 && !loading && (
          <div className="px-4 py-2.5 border-t border-border flex-shrink-0 flex items-center justify-between bg-muted/30">
            <Button
              variant="outline"
              size="sm"
              onClick={handleMarkAllPresent}
              disabled={isSaving}
            >
              Mark All Present for Entire Month
            </Button>
            <span className="text-xs text-muted-foreground">
              {closedDayCount > 0
                ? "Shaded columns have no classes (School Settings → School Calendar). Changes are saved automatically."
                : "Changes are saved automatically"}
            </span>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
