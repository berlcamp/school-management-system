"use client";

import { TablePagination } from "@/components/TablePagination";
import { TableSkeleton } from "@/components/TableSkeleton";
import { ExamBuilderModal } from "@/components/examinations/ExamBuilderModal";
import { ExamList } from "@/components/examinations/ExamList";
import {
  TosFilter,
  type TosFilterValue,
} from "@/components/examinations/TosFilter";
import { Button } from "@/components/ui/button";
import { PER_PAGE } from "@/lib/constants";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hook";
import { addList } from "@/lib/redux/listSlice";
import { supabase } from "@/lib/supabase/client";
import { visibleTierFilter } from "@/lib/utils/examVisibility";
import { isTeacherRole } from "@/lib/constants/userTypes";
import {
  type ExamTosScope,
  type TeacherLoadSubject,
  examInTeacherLoad,
} from "@/lib/utils/examSubjectScope";
import { escapeIlikePattern } from "@/lib/utils";
import { FileText, Plus } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";

const TOS_JOIN =
  "*, tos:tos_id!inner(subject_name, grade_level, exam_type, grading_period, school_year, title)";

type ScheduleRow = {
  subject_id: number | string;
  school_year: string | number;
  section: { grade_level: number | null } | { grade_level: number | null }[] | null;
  subject:
    | { name: string; grade_level: number | null; mapeh_component: string | null; tle_component: string | null }
    | { name: string; grade_level: number | null; mapeh_component: string | null; tle_component: string | null }[]
    | null;
};

const SCHEDULE_SELECT =
  "subject_id, school_year, section:section_id(grade_level), subject:subject_id(name, grade_level, mapeh_component, tle_component)";

const one = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v);

function toLoad(rows: ScheduleRow[]): TeacherLoadSubject[] {
  return rows.flatMap((row) => {
    const subject = one(row.subject);
    const section = one(row.section);
    if (!subject) return [];
    return [
      {
        subject_id: String(row.subject_id),
        name: subject.name,
        grade_level: section?.grade_level ?? subject.grade_level,
        school_year: String(row.school_year),
        mapeh_component: subject.mapeh_component,
        tle_component: subject.tle_component,
      },
    ];
  });
}

/**
 * What a teacher teaches, every school year: the subjects they are scheduled
 * for, plus every subject scheduled in a section they advise — an adviser
 * usually teaches the whole class, whoever the schedule names. A section they
 * advise with no schedules at all counts as every subject at its grade.
 */
async function fetchTeacherLoad(teacherId: number): Promise<TeacherLoadSubject[]> {
  const [own, advised] = await Promise.all([
    supabase.from("sms_subject_schedules").select(SCHEDULE_SELECT).eq("teacher_id", teacherId),
    supabase
      .from("sms_sections")
      .select("id, grade_level, school_year")
      .eq("section_adviser_id", teacherId),
  ]);
  if (own.error) throw own.error;
  if (advised.error) throw advised.error;

  const load = toLoad((own.data ?? []) as unknown as ScheduleRow[]);
  const sections = (advised.data ?? []) as {
    id: number;
    grade_level: number | string | null;
    school_year: string | null;
  }[];
  if (sections.length === 0) return load;

  const inSections = await supabase
    .from("sms_subject_schedules")
    .select(`section_id, ${SCHEDULE_SELECT}`)
    .in("section_id", sections.map((s) => s.id));
  if (inSections.error) throw inSections.error;
  const rows = (inSections.data ?? []) as unknown as (ScheduleRow & { section_id: number })[];
  load.push(...toLoad(rows));

  const scheduled = new Set(rows.map((r) => Number(r.section_id)));
  for (const s of sections) {
    if (scheduled.has(Number(s.id)) || s.grade_level == null || !s.school_year) continue;
    load.push({
      subject_id: "",
      name: "",
      grade_level: Number(s.grade_level),
      school_year: String(s.school_year),
      any_subject: true,
    });
  }
  return load;
}

export default function Page() {
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const [modalAddOpen, setModalAddOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<TosFilterValue>({ keyword: "" });

  const dispatch = useAppDispatch();
  const list = useAppSelector((state) => state.list.value);
  const user = useAppSelector((state) => state.user.user);
  const userId = user?.system_user_id ?? null;
  const schoolId = user?.school_id != null ? Number(user.school_id) : null;
  const userType = user?.type ?? null;
  const filterKeywordRef = useRef(filter.keyword);

  const handleFilterChange = useCallback((newFilter: TosFilterValue) => {
    setFilter(newFilter);
    if (filterKeywordRef.current !== newFilter.keyword) {
      filterKeywordRef.current = newFilter.keyword;
      setPage(1);
    }
  }, []);

  useEffect(() => {
    if (!userId) return;
    let isMounted = true;
    dispatch(addList([]));

    const fetchData = async () => {
      setLoading(true);
      // Division-authored + this school's shared + this teacher's own (160) —
      // and, for the school head, assistant head, school admin or a super admin, every exam at the
      // active school (they answer for the school's papers; the super admin walks the scan
      // flow end to end). Opening a sealed paper still needs its code (161/236).
      const keywordFilter = filter.keyword
        ? `title.ilike.%${escapeIlikePattern(filter.keyword)}%,version_label.ilike.%${escapeIlikePattern(filter.keyword)}%`
        : null;
      const tierFilter = visibleTierFilter(userId, schoolId, userType);

      let query = supabase
        .from("sms_exams")
        .select(TOS_JOIN, { count: "exact" })
        .or(tierFilter);
      if (keywordFilter) query = query.or(keywordFilter);
      if (filter.grade_level !== undefined) {
        query = query.eq("tos.grade_level", filter.grade_level);
      }
      if (filter.school_year) {
        query = query.eq("tos.school_year", filter.school_year);
      }

      // A teacher sees their own exams and those for the subjects and grade
      // levels they teach — scheduled, or in a section they advise
      // (lib/utils/examSubjectScope.ts).
      // The matching ids are found first so the page and its count stay right.
      if (isTeacherRole(userType)) {
        try {
          const [load, candidates] = await Promise.all([
            fetchTeacherLoad(Number(userId)),
            (() => {
              let ids = supabase
                .from("sms_exams")
                .select(
                  "id, created_by, tos:tos_id!inner(subject_id, subject_name, grade_level, school_year)",
                )
                .or(tierFilter);
              if (keywordFilter) ids = ids.or(keywordFilter);
              if (filter.grade_level !== undefined) {
                ids = ids.eq("tos.grade_level", filter.grade_level);
              }
              if (filter.school_year) {
                ids = ids.eq("tos.school_year", filter.school_year);
              }
              return ids.limit(5000);
            })(),
          ]);
          if (candidates.error) throw candidates.error;
          const allowed = (candidates.data ?? [])
            .filter((e) => {
              if (String(e.created_by) === String(userId)) return true;
              const tos = (Array.isArray(e.tos) ? e.tos[0] : e.tos) as ExamTosScope | null;
              return !!tos && examInTeacherLoad(tos, load);
            })
            .map((e) => Number(e.id));
          if (!isMounted) return;
          if (allowed.length === 0) {
            dispatch(addList([]));
            setTotalCount(0);
            setLoading(false);
            return;
          }
          query = query.in("id", allowed);
        } catch (err) {
          console.error(err);
          if (!isMounted) return;
          toast.error("Could not load your subjects; showing every exam you can open.");
        }
      }

      const { data, count, error } = await query
        .range((page - 1) * PER_PAGE, page * PER_PAGE - 1)
        .order("created_at", { ascending: false });

      if (!isMounted) return;
      if (error) {
        console.error(error);
      } else {
        dispatch(addList(data || []));
        setTotalCount(count || 0);
      }
      setLoading(false);
    };

    fetchData();
    return () => {
      isMounted = false;
    };
  }, [page, filter, dispatch, userId, schoolId, userType]);

  return (
    <div>
      <div className="app__title">
        <Link
          href="/teacher/examinations"
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          ← Examinations
        </Link>
        <h1 className="app__title_text flex items-center gap-2">
          <FileText className="h-5 w-5" />
          Exam Creator
        </h1>
        <div className="app__title_actions">
          <TosFilter filter={filter} setFilter={handleFilterChange} />
          <Button
            variant="green"
            onClick={() => setModalAddOpen(true)}
            size="sm"
          >
            <Plus className="w-4 h-4 mr-1.5" />
            Create Exam
          </Button>
        </div>
      </div>
      <div className="app__content">
        {loading ? (
          <TableSkeleton />
        ) : list.length === 0 ? (
          <div className="app__empty_state">
            <div className="app__empty_state_icon">
              <FileText className="w-12 h-12 mx-auto text-muted-foreground" />
            </div>
            <p className="app__empty_state_title">No exams found</p>
            <p className="app__empty_state_description">
              {filter.keyword ||
              filter.grade_level !== undefined ||
              filter.school_year
                ? "Try adjusting your search criteria"
                : isTeacherRole(userType)
                  ? "Create an exam from a TOS. Exams shared by your school or the division appear here for the subjects and grade levels you teach or advise."
                  : "Create an exam from a TOS, or ones shared by the division will appear here"}
            </p>
          </div>
        ) : (
          <ExamList mode="teacher" userId={userId} schoolId={schoolId} />
        )}

        {totalCount > 0 && totalCount > PER_PAGE && (
          <TablePagination
            page={page}
            totalCount={totalCount}
            perPage={PER_PAGE}
            onPageChange={setPage}
            disabled={loading}
          />
        )}

        <ExamBuilderModal
          isOpen={modalAddOpen}
          onClose={() => setModalAddOpen(false)}
          mode="teacher"
          schoolId={schoolId}
          userId={userId}
        />
      </div>
    </div>
  );
}
