"use client";

import { learnerSexKey } from "@/lib/utils/learnerSex";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useSchoolSettings } from "@/hooks/useSchoolSettings";
import { isSelectiveSubject } from "@/lib/constants";
import {
  MAPEH_LABEL,
  getMapehComponent,
  getMapehComponentShortLabel,
} from "@/lib/constants/mapeh";
import {
  getTleComponent,
  getTleComponentShortLabel,
  tleParentLabel,
} from "@/lib/constants/tle";
import { useAppSelector } from "@/lib/redux/hook";
import { supabase } from "@/lib/supabase/client";
import { getCurrentSchoolYear } from "@/lib/utils/schoolYear";
import { scheduleCoversPeriod } from "@/lib/utils/scheduleTerms";
import { shouldTakeOverRecord } from "@/lib/utils/classRecordOwnership";
import { recordHasScores } from "@/lib/utils/scheduleHandover";
import { fetchStaffNames } from "@/lib/utils/staff";
import {
  ClassRecord,
  ClassRecordBlockRow,
  ClassRecordItem,
  Student,
} from "@/types";
import {
  AlertTriangle,
  ArrowDownAZ,
  CheckCircle2,
  HelpCircle,
  Info,
  Loader2,
  Maximize2,
  Minimize2,
  Plus,
  Printer,
  Undo2,
  WifiOff,
  X,
  XCircle,
} from "lucide-react";
import { generateClassRecordPrint } from "@/lib/pdf/generateClassRecord";
import { pacePageHref, usesPaceForm } from "@/lib/constants/pace";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ClassRecordSubjectOption } from "../page";
import { ClassRecordItemModal } from "./ClassRecordItemModal";
import { DescriptorSummary } from "./DescriptorSummary";
import { useWideScreen } from "./useWideScreen";
import { useScoreSync } from "./useScoreSync";
import {
  QueuedScore,
  isNetworkError,
  listQueued,
  overlayQueued,
} from "@/lib/offline/scoreQueue";
import { MAX_FINAL_GRADE } from "@/lib/constants/gradeAdjustments";
import { fetchTermPoints } from "@/lib/utils/gradeAdjustments";
import { FinalGradeView } from "./FinalGradeView";
import { TransmutationInfoModal } from "./TransmutationInfoModal";
import {
  ClassRecordBlock,
  blockColSpan,
  blockPS,
  blockWS,
  blocksOf,
  descriptor,
  groupBlocks,
  hasNestedBlocks,
  initialGrade,
  isWeightedBlock,
  itemWS,
  itemWeightTotal,
  itemWeightsValid,
  itemsOfBlock,
  layoutOf,
  learnerName,
  maxTotalOf,
  rawTotalOf,
  schemeOf,
  termGrade,
  totalWeight,
  weightsValid,
} from "./classRecordUtils";
import {
  CLASS_RECORD_FORM_LAYOUTS,
  ClassRecordFormLayout,
  DEFAULT_GRADING_SCHEME,
  alwaysTransmutes,
  blockSeedsFor,
  matchWeightPreset,
  suggestFormLayout,
  suggestWeightPreset,
  suggestGradingScheme,
  suggestUseTransmutation,
  suggestOldShsWeightPreset,
  weightPresetsFor,
} from "@/lib/constants/classRecord";
import { ENROLLED_LIFECYCLE_STATUSES } from "@/lib/constants/enrollment";
import { getTrackForStrand, isOldShsCurriculum } from "@/lib/constants/shs";
import { getGradingPeriodsForSection } from "@/lib/utils/schoolYear";

/**
 * The parent learning area and component of a subject, for the Subject &
 * Section dropdown — `null` for an ordinary subject.
 *
 * MAPEH (155) and EPP/TLE (174) components are ordinary rows in
 * `sms_subjects`; the parent is computed at print time and never stored, so
 * the subject name alone ("Music and Arts", "ICT") does not say which area a
 * class record belongs to. The EPP/TLE caption follows the section's grade
 * level exactly as the report card chooses it — a subject does not change when
 * it is reused a grade up.
 */
function learningAreaComponent(
  subject: ClassRecordSubjectOption
): string | null {
  const mapeh = getMapehComponent(subject);
  if (mapeh) {
    return `${MAPEH_LABEL} · ${getMapehComponentShortLabel(mapeh)}`;
  }
  const tle = getTleComponent(subject);
  if (tle) {
    return `${tleParentLabel(subject.grade_level)} · ${getTleComponentShortLabel(
      tle
    )}`;
  }
  return null;
}

type ItemModalState =
  | { mode: "add"; block: ClassRecordBlock }
  | { mode: "edit"; item: ClassRecordItem; blockLabel: string };

type RemoveTarget = { item: ClassRecordItem };

interface ClassRecordTableProps {
  schoolYear: string;
  setSchoolYear: (value: string) => void;
  schoolYearOptions: string[];
  subjects: ClassRecordSubjectOption[];
  selectedSubject: string;
  setSelectedSubject: (value: string) => void;
  teacherId: number;
  schoolId: number | null;
  /** School heads browse any teacher's record but cannot edit or post. */
  readOnly?: boolean;
}

type ScoreMap = Record<string, Record<string, number | null>>; // studentId -> itemId -> score

// The fixed Examinations items — ST1 / ST2 / TE on both the old form and the
// updated one (weights editable, columns are not).
const ST_FIXED_ITEMS = [
  { label: "ST1", weight: 30 },
  { label: "ST2", weight: 30 },
  { label: "TE", weight: 40 },
] as const;

export function ClassRecordTable({
  schoolYear,
  setSchoolYear,
  schoolYearOptions,
  subjects,
  selectedSubject,
  setSelectedSubject,
  teacherId,
  schoolId,
  readOnly: readOnlyProp = false,
}: ClassRecordTableProps) {
  const [subjectId, sectionId] = selectedSubject
    ? selectedSubject.split("_")
    : ["", ""];

  // The section the selected subject is taught in decides the shape of the
  // record: an old-curriculum SHS section (migration 189) has four semestral
  // quarters, DO 8 s.2015 transmutation and the SHS weight splits, where every
  // other section this school year has three MATATAG terms.
  const selectedOption = subjects.find(
    (s) => s.id === subjectId && s.section_id === sectionId
  );
  const shsCurriculum = selectedOption?.shs_curriculum ?? null;
  // Grade 1 is rated on the PACE form, not graded on a class record
  // (migration 180): nothing below opens, and no record row is created.
  const isGrade1 = usesPaceForm(selectedOption?.grade_level);
  const oldShs = isOldShsCurriculum(shsCurriculum);
  const periods = getGradingPeriodsForSection(schoolYear, shsCurriculum);
  const weightPresets = weightPresetsFor(shsCurriculum);

  // Opens on the first term the teacher is scheduled for (223) rather than
  // always Term 1; the table remounts when the subject changes.
  const coveredPeriods = selectedOption?.coveredPeriods ?? null;
  const [term, setTerm] = useState<number>(
    () =>
      periods.find((p) => scheduleCoversPeriod(coveredPeriods, p.value))?.value ??
      periods[0]?.value ??
      1,
  );
  const [view, setView] = useState<"term" | "final">("term");
  const wideScreen = useWideScreen();
  const [record, setRecord] = useState<ClassRecord | null>(null);
  const [items, setItems] = useState<ClassRecordItem[]>([]);
  // Empty on a standard record — its three weight columns are the blocks.
  const [blockRows, setBlockRows] = useState<ClassRecordBlockRow[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [scores, setScores] = useState<ScoreMap>({});
  // Last value accepted by the database, per cell. A score that fails the
  // Highest Possible Score check is never written, so the cell falls back to
  // this rather than keeping an impossible number on screen.
  const savedScores = useRef<ScoreMap>({});
  // Same idea for an item's Highest Possible Score, which is edited inline for
  // the fixed ST columns: a rejected change has to fall back to something.
  const savedMaxScores = useRef<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [posting, setPosting] = useState(false);
  const [unposting, setUnposting] = useState(false);
  const [unpostOpen, setUnpostOpen] = useState(false);
  // What sms_grades currently holds for this record, per learner — the figure
  // the report card and SF9 print. Compared against the Term Grade column to
  // tell the teacher when the two have come apart; see `stalePost` below.
  const [postedGrades, setPostedGrades] = useState<Record<string, number>>({});
  // Migration 200 — learners whose grade for this term was carried over from
  // their previous school's SF9. The RPC never overwrites these, so their row
  // is locked here and they are left out of the stale-post warning.
  const [carried, setCarried] = useState<Record<string, string>>({});
  // Approved additional points on this term (240), already inside what is
  // posted: the scores alone give the grade without them.
  const [termPoints, setTermPoints] = useState<Record<string, number>>({});
  // The learners `post_class_record_grades` actually writes a grade for. On a
  // selective subject (migration 179) the roster on screen also carries anyone
  // who already has a grade, including a learner since dropped or transferred
  // out — the RPC skips them, so counting them would leave the warning below
  // permanently on with nothing a teacher could do about it.
  const [postableIds, setPostableIds] = useState<Set<string>>(new Set());
  // True between a score edit and the auto-post that follows it, so the
  // warning does not flash on every keystroke while the post is on its way.
  const [postPending, setPostPending] = useState(false);
  const [isValid, setIsValid] = useState(false);
  const [validating, setValidating] = useState(true);
  const [itemModal, setItemModal] = useState<ItemModalState | null>(null);
  const [removeTarget, setRemoveTarget] = useState<RemoveTarget | null>(null);
  const [removing, setRemoving] = useState(false);
  const [transmuteInfoOpen, setTransmuteInfoOpen] = useState(false);
  // Bumped after the form is re-laid-out, to re-read items and blocks.
  const [reloadKey, setReloadKey] = useState(0);
  const [changingLayout, setChangingLayout] = useState(false);

  const fullUser = useAppSelector((state) => state.user.user);
  const isPreviousYear = schoolYear !== getCurrentSchoolYear();
  const { settings } = useSchoolSettings(true, fullUser?.school_id);
  // Migration 223: a scheduled teacher whose rows do not cover this term may
  // view it but not edit. The verdict is returned by `validateAssignment` and
  // handed to `ensureRecord` as an argument: `ensureRecord` is a callback
  // closed over the render the load effect started in, so it cannot see state
  // set mid-run, and a shared ref would be clobbered by a superseded run.
  const [termViewOnly, setTermViewOnly] = useState(false);
  // Name of another teacher who keeps this term's record (223); null when the
  // record is the viewer's own.
  const [encodedBy, setEncodedBy] = useState<string | null>(null);
  const readOnly = readOnlyProp || termViewOnly;
  // `readOnly` (school head oversight) disables every mutating control just like
  // the previous-year lock does, so reuse the same `editLocked` gate throughout.
  const editLocked =
    readOnly || (isPreviousYear && !settings.allow_edit_previous_school_year);

  const postTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A post that failed for lack of a connection; retried when it returns.
  const postDeferred = useRef(false);

  // Offline score queue. While offline only scores can be entered: they are
  // kept on the device and sent when the connection returns. Everything else
  // (items, weights, form, posting) needs the server, so `locked` — which
  // gates all of it — includes `offline`, while score cells use `editLocked`.
  const ownerId = fullUser?.id ?? null;
  const sync = useScoreSync(ownerId, {
    onSynced: (entry) => {
      if (String(record?.id) !== entry.recordId) return;
      savedScores.current = {
        ...savedScores.current,
        [entry.studentId]: {
          ...(savedScores.current[entry.studentId] || {}),
          [entry.itemId]: entry.rawScore,
        },
      };
    },
    onRefused: (entry, message) => {
      if (String(record?.id) === entry.recordId) {
        revertScore(entry.studentId, entry.itemId);
      }
      toast.error(`A score kept offline was not saved: ${message}`);
    },
    onRecordFlushed: (recordId) => {
      if (record && String(record.id) === recordId) {
        postDeferred.current = false;
        schedulePost();
      } else {
        postOtherRecord(recordId);
      }
    },
    onReconnect: () => {
      if (postDeferred.current && record) {
        postDeferred.current = false;
        schedulePost();
      }
    },
  });
  const offline = sync.offline;
  const locked = editLocked || offline;
  const queuedHere = record
    ? sync.queued.filter((q) => q.recordId === String(record.id))
    : [];
  const queuedElsewhere = sync.queued.length - queuedHere.length;
  const pendingCells = new Set(queuedHere.map((q) => `${q.studentId}:${q.itemId}`));
  const failedHere = record
    ? sync.failed.filter((f) => f.recordId === String(record.id))
    : [];
  const failedElsewhere = sync.failed.length - failedHere.length;

  // ----- data loading -------------------------------------------------------
  const validateAssignment = useCallback(async (): Promise<{
    valid: boolean;
    viewOnly: boolean;
  }> => {
    if (!sectionId || !subjectId || !teacherId || !schoolYear)
      return { valid: false, viewOnly: false };
    // Super admins can edit any section's class record (testing/oversight);
    // school heads (readOnly) may view any section without an assignment.
    if (fullUser?.type === "super admin" || readOnlyProp)
      return { valid: true, viewOnly: false };
    // Advisers edit every term: adviser access is not schedule-based.
    const { data: section } = await supabase
      .from("sms_sections")
      .select("section_adviser_id")
      .eq("id", sectionId)
      .eq("section_adviser_id", teacherId)
      .eq("school_year", schoolYear)
      .maybeSingle();
    if (section) return { valid: true, viewOnly: false };
    // A subject that meets in several time blocks is several
    // `sms_subject_schedules` rows, so read them all (a maybeSingle errors on
    // more than one, which read as "not assigned" for the most-assigned).
    const { data: rows } = await supabase
      .from("sms_subject_schedules")
      .select("grading_periods")
      .eq("teacher_id", teacherId)
      .eq("subject_id", subjectId)
      .eq("section_id", sectionId)
      .eq("school_year", schoolYear);
    if (rows && rows.length > 0) {
      // Assigned, but maybe not in this term (223): view, don't edit.
      return {
        valid: true,
        viewOnly: !rows.some((r) =>
          scheduleCoversPeriod(r.grading_periods as number[] | null, term),
        ),
      };
    }
    return { valid: false, viewOnly: false };
  }, [sectionId, subjectId, teacherId, schoolYear, fullUser?.type, readOnlyProp, term]);

  /**
   * Lay out a freshly created — or freshly re-laid-out — record: the blocks a
   * non-standard form needs, and the fixed Examinations columns (ST1/ST2/TE),
   * which every form carries.
   */
  const seedForm = async (
    recordId: string,
    layout: ClassRecordFormLayout
  ): Promise<void> => {
    const seeds = blockSeedsFor(layout);

    if (seeds.length === 0) {
      // Standard form: the three weight columns are the blocks, so the fixed
      // Examinations columns hang off the component alone, exactly as in 081.
      await supabase.from("sms_class_record_items").insert(
        ST_FIXED_ITEMS.map((f, idx) => ({
          class_record_id: Number(recordId),
          component: "ST",
          label: f.label,
          max_score: 100,
          weight: f.weight,
          position: idx,
        }))
      );
      return;
    }

    const { data: inserted } = await supabase
      .from("sms_class_record_blocks")
      .insert(
        seeds.map((b) => ({
          class_record_id: Number(recordId),
          component: b.component,
          code: b.code,
          label: b.label,
          weight: b.weight,
          position: b.position,
        }))
      )
      .select();

    const examBlock = (inserted || []).find(
      (b) => (b as ClassRecordBlockRow).component === "ST"
    ) as ClassRecordBlockRow | undefined;

    if (examBlock) {
      await supabase.from("sms_class_record_items").insert(
        ST_FIXED_ITEMS.map((f, idx) => ({
          class_record_id: Number(recordId),
          block_id: Number(examBlock.id),
          component: "ST",
          label: f.label,
          max_score: 100,
          weight: f.weight,
          position: idx,
        }))
      );
    }
  };

  const ensureRecord = useCallback(async (viewOnly: boolean): Promise<{ record: ClassRecord | null; encodedBy: string | null }> => {
    const { data: existing } = await supabase
      .from("sms_class_records")
      .select("*")
      .eq("subject_id", subjectId)
      .eq("section_id", sectionId)
      .eq("school_year", schoolYear)
      .eq("grading_period", term)
      .maybeSingle();
    if (existing) {
      const found = existing as ClassRecord;
      const ownerId = found.teacher_id == null ? null : Number(found.teacher_id);
      // School heads and view-only terms never move a record; super admin and
      // advisers are not scheduled teachers, so they have nothing to take over.
      if (ownerId === teacherId) return { record: found, encodedBy: null };
      const mayTakeOver =
        !readOnlyProp && !viewOnly && fullUser?.type !== "super admin";
      if (mayTakeOver) {
      try {
        // Migration 223: an empty record whose owner no longer teaches this
        // term passes to the teacher who does, so their posted grades carry
        // their own id. A record with any score stays where it is.
        const coversTerm = async (id: number): Promise<boolean> => {
          const { data: rows, error } = await supabase
            .from("sms_subject_schedules")
            .select("grading_periods")
            .eq("teacher_id", id)
            .eq("subject_id", subjectId)
            .eq("section_id", sectionId)
            .eq("school_year", schoolYear);
          if (error) throw new Error(error.message);
          return (rows ?? []).some((r) =>
            scheduleCoversPeriod(r.grading_periods as number[] | null, term),
          );
        };
        const openerCovers = await coversTerm(teacherId);
        const ownerCoversPeriod = ownerId == null ? false : await coversTerm(ownerId);
        const hasScores = await recordHasScores(supabase, Number(found.id));
        if (
          shouldTakeOverRecord({
            openerId: teacherId,
            ownerId,
            ownerCoversPeriod,
            hasScores,
            openerCovers,
          })
        ) {
          const { data: moved, error } = await supabase
            .from("sms_class_records")
            .update({ teacher_id: teacherId })
            .eq("id", found.id)
            .select()
            .maybeSingle();
          if (!error && moved) return { record: moved as ClassRecord, encodedBy: null };
        }
      } catch (e) {
        console.error(e);
      }
      }
      // Returned, not set: the caller applies it only if its run is current
      let keeperName: string | null = null;
      if (ownerId != null) {
        const names = await fetchStaffNames([ownerId]);
        keeperName = names[String(ownerId)] ?? null;
      }
      return { record: found, encodedBy: keeperName };
    }

    // View-only browsers (school heads) never create records; a missing record
    // for the selected term simply means the teacher hasn't started it yet.
    if (readOnlyProp || viewOnly) return { record: null, encodedBy: null };

    if (!schoolId) {
      toast.error("Your account has no school assigned.");
      return { record: null, encodedBy: null };
    }

    // The updated DepEd form weights the three components per learning area,
    // so a new record opens on the preset its subject calls for rather than on
    // one blanket 20/50/30. Only a suggestion — the weights stay editable.
    const subj = subjects.find(
      (s) => s.id === subjectId && s.section_id === sectionId
    );
    // Senior High splits its weights by subject type and track, not by
    // learning area, so an old-curriculum section picks from its own presets
    // (migration 189) and never from the K-10 ones.
    const preset = oldShs
      ? suggestOldShsWeightPreset({
          shsCategory: subj?.shs_category ?? null,
          track: subj?.strand ? (getTrackForStrand(subj.strand) ?? null) : null,
        })
      : suggestWeightPreset({
          name: subj?.name ?? "",
          mapehComponent: subj?.mapeh_component ?? null,
        });

    // GMRC / Values Education prints on a six-domain form. Suggested from the
    // subject name at creation, when the record is still empty; the teacher can
    // change it in the header until a score is encoded (migration 175).
    const layout = suggestFormLayout(subj?.name ?? "");

    // `grading_scheme` follows the column default (migration 173) for every
    // section but one: an old-curriculum SHS section opens on DO 8, s.2015,
    // whose transmutation table differs from the updated one by up to seven
    // points against the learner (migration 189). Written on the row here and
    // never re-derived afterwards.
    const { data: created, error } = await supabase
      .from("sms_class_records")
      .insert({
        school_id: schoolId,
        teacher_id: teacherId,
        subject_id: Number(subjectId),
        section_id: Number(sectionId),
        school_year: schoolYear,
        grading_period: term,
        form_layout: layout,
        ww_weight: preset.ww,
        pt_weight: preset.pt,
        st_weight: preset.st,
        ...(oldShs && {
          grading_scheme: suggestGradingScheme(shsCurriculum),
          use_transmutation: suggestUseTransmutation(shsCurriculum),
        }),
      })
      .select()
      .single();
    if (error) {
      console.error(error);
      toast.error("Could not open class record.");
      return { record: null, encodedBy: null };
    }
    await seedForm(String(created.id), layout);
    return { record: created as ClassRecord, encodedBy: null };
  }, [
    schoolId,
    subjectId,
    sectionId,
    schoolYear,
    term,
    teacherId,
    readOnlyProp,
    fullUser?.type,
    subjects,
    oldShs,
    shsCurriculum,
  ]);

  const loadStudents = useCallback(
    async (isSelective: boolean): Promise<Student[]> => {
      let studentIds: string[] = [];
      if (isSelective) {
        // The roster, UNION whoever already has a grade for the subject.
        // Removing a learner from a roster must never hide scores already
        // encoded against them — the same rule the grade entry table and the
        // report card apply (migration 179).
        const [{ data }, { data: gradedRows }] = await Promise.all([
          supabase
            .from("sms_student_subjects")
            .select("student_id")
            .eq("subject_id", subjectId)
            .eq("section_id", sectionId)
            .eq("school_year", schoolYear),
          supabase
            .from("sms_grades")
            .select("student_id")
            .eq("subject_id", subjectId)
            .eq("section_id", sectionId)
            .eq("school_year", schoolYear)
            .gt("grade", 0),
        ]);
        studentIds = Array.from(
          new Set([
            ...(data || []).map((d) => String(d.student_id)),
            ...(gradedRows || []).map((g) => String(g.student_id)),
          ])
        );
      } else {
        const { data } = await supabase
          .from("sms_enrollments")
          .select("student_id, enrollment_status")
          .eq("section_id", sectionId)
          .eq("school_year", schoolYear)
          .eq("status", "approved")
          .in("enrollment_status", ENROLLED_LIFECYCLE_STATUSES);
        studentIds = (data || []).map((d) => String(d.student_id));
      }
      if (studentIds.length === 0) return [];
      const { data: studentRows } = await supabase
        .from("sms_students")
        .select("*")
        .in("id", studentIds)
        .order("last_name")
        .order("first_name");
      return (studentRows || []) as Student[];
    },
    [subjectId, sectionId, schoolYear]
  );

  const loadScores = useCallback(
    async (
      recordId: string,
      itemRows: ClassRecordItem[],
      studentRows: Student[]
    ) => {
      const itemIds = itemRows.map((i) => i.id);
      const map: ScoreMap = {};
      studentRows.forEach((s) => (map[s.id] = {}));
      if (itemIds.length > 0) {
        const { data } = await supabase
          .from("sms_class_record_scores")
          .select("item_id, student_id, raw_score")
          .in("item_id", itemIds);
        (data || []).forEach((row) => {
          const sid = String(row.student_id);
          if (!map[sid]) map[sid] = {};
          map[sid][String(row.item_id)] =
            row.raw_score === null ? null : Number(row.raw_score);
        });
      }
      savedScores.current = map;
      // Scores typed offline and not yet sent are shown over the database's
      // values, so the teacher sees what they entered.
      let queued: QueuedScore[] = [];
      if (ownerId) {
        try {
          queued = await listQueued(ownerId);
        } catch {
          queued = [];
        }
      }
      setScores(overlayQueued(map, queued, recordId));
    },
    [ownerId]
  );

  /**
   * The posted Quarterly Grades for this record — what the report card, SF9
   * and the student portal actually print.
   *
   * Read back rather than assumed: posting is a debounced background call
   * (`schedulePost`), so it can fail on a dropped connection, or never fire at
   * all if the teacher closes the tab within its 1.5 s. Either way the class
   * record on screen is right and the card is a term behind, with nothing
   * saying so. Comparing the two is the only honest way to know.
   */
  const loadPostedGrades = useCallback(async () => {
    if (!sectionId || !subjectId || !schoolYear) return;
    const [{ data }, { data: enrolled }, points] = await Promise.all([
      supabase
        .from("sms_grades")
        .select("student_id, grade, carried_from_school")
        .eq("subject_id", subjectId)
        .eq("section_id", sectionId)
        .eq("grading_period", term)
        .eq("school_year", schoolYear),
      // The same predicate the RPC loops over, so the two cannot disagree
      // about who is supposed to have a posted grade.
      supabase
        .from("sms_enrollments")
        .select("student_id")
        .eq("section_id", sectionId)
        .eq("school_year", schoolYear)
        .eq("status", "approved")
        .in("enrollment_status", ENROLLED_LIFECYCLE_STATUSES),
      fetchTermPoints(sectionId, subjectId, schoolYear, term),
    ]);
    setTermPoints(points);
    setPostedGrades(
      Object.fromEntries(
        (data || []).map((row) => [String(row.student_id), Number(row.grade)])
      )
    );
    setCarried(
      Object.fromEntries(
        (data || [])
          .filter((row) => row.carried_from_school)
          .map((row) => [String(row.student_id), String(row.carried_from_school)])
      )
    );
    setPostableIds(
      new Set((enrolled || []).map((row) => String(row.student_id)))
    );
  }, [subjectId, sectionId, term, schoolYear]);

  useEffect(() => {
    let mounted = true;
    const run = async () => {
      if (!sectionId || !subjectId || isGrade1) {
        setIsValid(false);
        setValidating(false);
        return;
      }
      setValidating(true);
      setLoading(true);
      setRecord(null);
      setItems([]);
      setBlockRows([]);
      setStudents([]);
      setScores({});
      setPostedGrades({});
      setCarried({});
      setPostableIds(new Set());
      setPostPending(false);
      setEncodedBy(null);
      savedScores.current = {};
      savedMaxScores.current = {};

      const { valid, viewOnly } = await validateAssignment();
      if (!mounted) return;
      setTermViewOnly(viewOnly);
      setIsValid(valid);
      setValidating(false);
      if (!valid) {
        setLoading(false);
        return;
      }

      const { record: rec, encodedBy: keeper } = await ensureRecord(viewOnly);
      if (!mounted) return;
      setEncodedBy(keeper);
      setRecord(rec);

      // A read-only viewer may open a term the teacher hasn't started, so `rec`
      // can be null. Still load the roster so the Final Grade tab works; there
      // are simply no items/scores for the empty term.
      // Migration 179: the roster question is `selective_enrolment`, not
      // `is_madrasah` — an EPP/TLE component or an SPA strand carries a roster
      // while still counting toward the general average.
      const selected = subjects.find(
        (s) => s.id === subjectId && s.section_id === sectionId
      );
      const isSelective = selected ? isSelectiveSubject(selected) : false;
      const studentRows = await loadStudents(isSelective);
      if (!mounted) return;
      setStudents(studentRows);

      if (!rec) {
        setItems([]);
        setBlockRows([]);
        setScores({});
        setLoading(false);
        return;
      }

      const [{ data: itemRows }, { data: blockData }] = await Promise.all([
        supabase
          .from("sms_class_record_items")
          .select("*")
          .eq("class_record_id", rec.id)
          .order("component")
          .order("position"),
        supabase
          .from("sms_class_record_blocks")
          .select("*")
          .eq("class_record_id", rec.id)
          .order("position"),
      ]);
      if (!mounted) return;
      setBlockRows((blockData || []) as ClassRecordBlockRow[]);
      const loadedItems = (itemRows || []) as ClassRecordItem[];
      savedMaxScores.current = Object.fromEntries(
        loadedItems.map((i) => [i.id, Number(i.max_score)])
      );
      setItems(loadedItems);
      await loadScores(
        String(rec.id),
        (itemRows || []) as ClassRecordItem[],
        studentRows
      );
      await loadPostedGrades();
      if (mounted) setLoading(false);
    };
    run();
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSubject, schoolYear, term, reloadKey, isGrade1]);

  // ----- mutations ----------------------------------------------------------
  /**
   * Publish the record's Term Grades to sms_grades, which is what the report
   * card, SF9 and the student portal read. Defined above `schedulePost`, which
   * calls it on a timer after every edit.
   */
  const postGrades = useCallback(
    async (recordId: string, silent = false) => {
      setPosting(true);
      const { data, error } = await supabase.rpc("post_class_record_grades", {
        p_class_record_id: Number(recordId),
      });
      setPosting(false);
      setPostPending(false);
      if (error && isNetworkError(error)) {
        // No connection: scores are safe, the post is retried when it returns.
        postDeferred.current = true;
        sync.reportNetworkFailure();
        toast.error(
          "You are offline. The grades will be posted when the connection returns."
        );
        return;
      }
      if (error) {
        // Reported even when the post was the automatic one. A silent failure
        // left the scores saved and the card printing the previous figures,
        // with the teacher told nothing; the warning on screen then stands
        // until a post succeeds.
        toast.error(
          silent
            ? "Scores are saved, but posting them to the report card failed."
            : "Failed to post grades."
        );
        console.error(error);
        return;
      }
      setRecord((r) => (r ? { ...r, is_posted: true } : r));
      await loadPostedGrades();
      if (!silent) toast.success(`Posted ${data ?? 0} learner grade(s).`);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loadPostedGrades]
  );

  /**
   * Scores queued offline for a class record that is not the one on screen
   * were just sent: post that record too, as its own page would have, unless
   * its teacher had unposted it (192).
   */
  const postOtherRecord = async (recordId: string) => {
    const { data } = await supabase
      .from("sms_class_records")
      .select("is_posted, unposted_at")
      .eq("id", recordId)
      .maybeSingle();
    if (!data || (!data.is_posted && data.unposted_at)) return;
    const { error } = await supabase.rpc("post_class_record_grades", {
      p_class_record_id: Number(recordId),
    });
    if (error) {
      toast.error(
        "Scores kept offline for another class record were saved, but posting them failed. Open that record and click Post Grades."
      );
    }
  };

  /**
   * Take this record's grades back off the report card, SF9 and the student
   * portal (migration 192) — for a record posted while trying the class record
   * out. Scores and items stay, so posting again restores the grades.
   */
  const unpostGrades = async () => {
    if (!record) return;
    if (postTimer.current) clearTimeout(postTimer.current);
    setUnposting(true);
    const { data, error } = await supabase.rpc("unpost_class_record_grades", {
      p_class_record_id: Number(record.id),
    });
    setUnposting(false);
    setPostPending(false);
    if (error) {
      toast.error(error.message || "Failed to unpost grades.");
      console.error(error);
      return;
    }
    setUnpostOpen(false);
    setRecord({
      ...record,
      is_posted: false,
      unposted_at: new Date().toISOString(),
    });
    await loadPostedGrades();
    toast.success(`Removed ${data ?? 0} posted grade(s).`);
  };

  // After an unpost the record stops auto-posting until the teacher posts by
  // hand, otherwise clearing the first test score would re-post the rest.
  const autoPostPaused = !!record && !record.is_posted && !!record.unposted_at;
  const hasPostedGrades =
    Object.keys(postedGrades).filter((id) => !carried[id]).length > 0;

  const schedulePost = useCallback(() => {
    if (!record) return;
    if (!record.is_posted && record.unposted_at) return;
    setPostPending(true);
    if (postTimer.current) clearTimeout(postTimer.current);
    postTimer.current = setTimeout(() => postGrades(record.id, true), 1500);
  }, [record, postGrades]);

  const patchRecord = async (fields: Partial<ClassRecord>) => {
    if (!record) return;
    setRecord({ ...record, ...fields });
    const { error } = await supabase
      .from("sms_class_records")
      .update(fields)
      .eq("id", record.id);
    if (error) toast.error("Failed to save record settings.");
  };

  /**
   * A block's weight lives in a record column on the standard form and in its
   * own row otherwise — the one place the two layouts genuinely differ.
   */
  const setBlockWeight = async (block: ClassRecordBlock, value: number) => {
    if (!record || locked) return;
    if (block.id === null) {
      const field =
        block.component === "WW"
          ? "ww_weight"
          : block.component === "PT"
            ? "pt_weight"
            : "st_weight";
      await patchRecord({ [field]: value } as Partial<ClassRecord>);
      return;
    }
    const blockId = block.id;
    setBlockRows((prev) =>
      prev.map((b) => (String(b.id) === blockId ? { ...b, weight: value } : b))
    );
    const { error } = await supabase
      .from("sms_class_record_blocks")
      .update({ weight: value })
      .eq("id", blockId);
    if (error) toast.error("Failed to save weight.");
    else schedulePost();
  };

  /**
   * Move the record between forms. This rewrites its columns, so migration 175
   * refuses it once any score is encoded — the error is surfaced rather than
   * pre-empted, because the database is the one that actually knows.
   */
  const changeLayout = async (next: ClassRecordFormLayout) => {
    if (!record || locked || next === layoutOf(record)) return;
    setChangingLayout(true);
    const { error } = await supabase
      .from("sms_class_records")
      .update({ form_layout: next })
      .eq("id", record.id);
    if (error) {
      setChangingLayout(false);
      toast.error(
        error.code === "23514"
          ? error.message
          : "Failed to change the class record form."
      );
      return;
    }
    // Blocks cascade their items away; a standard record's items hang off the
    // record itself, so both have to go before the new form is laid out.
    await supabase
      .from("sms_class_record_items")
      .delete()
      .eq("class_record_id", record.id);
    await supabase
      .from("sms_class_record_blocks")
      .delete()
      .eq("class_record_id", record.id);
    await seedForm(record.id, next);
    setChangingLayout(false);
    setReloadKey((k) => k + 1);
  };

  const addItem = async (
    block: ClassRecordBlock,
    values: { label: string; max_score: number }
  ): Promise<boolean> => {
    if (!record || locked) return false;
    const position = itemsOfBlock(items, block).length;
    const { data, error } = await supabase
      .from("sms_class_record_items")
      .insert({
        class_record_id: Number(record.id),
        // NULL on a standard record, where `component` alone places the column.
        block_id: block.id === null ? null : Number(block.id),
        component: block.component,
        max_score: values.max_score,
        label: values.label || null,
        position,
      })
      .select()
      .single();
    if (error || !data) {
      toast.error("Failed to add item.");
      return false;
    }
    const added = data as ClassRecordItem;
    savedMaxScores.current[added.id] = Number(added.max_score);
    setItems((prev) => [...prev, added]);
    schedulePost();
    return true;
  };

  const requestRemoveItem = (item: ClassRecordItem) => {
    if (!record || locked) return;
    setRemoveTarget({ item });
  };

  const confirmRemoveItem = async () => {
    if (!removeTarget) return;
    setRemoving(true);
    const { error } = await supabase
      .from("sms_class_record_items")
      .delete()
      .eq("id", removeTarget.item.id);
    setRemoving(false);
    if (error) {
      toast.error("Failed to remove item.");
      return;
    }
    setItems((prev) => prev.filter((i) => i.id !== removeTarget.item.id));
    setRemoveTarget(null);
    schedulePost();
  };

  const patchItem = async (
    id: string,
    fields: Partial<ClassRecordItem>
  ): Promise<boolean> => {
    const prevItems = items;
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...fields } : i)));
    const { error } = await supabase
      .from("sms_class_record_items")
      .update(fields)
      .eq("id", id);
    if (error) {
      toast.error("Failed to save item.");
      setItems(prevItems);
      return false;
    }
    if (fields.max_score !== undefined) {
      savedMaxScores.current[id] = Number(fields.max_score);
    }
    if ("max_score" in fields || "weight" in fields) schedulePost();
    return true;
  };

  // Inline editing for fixed ST items (weight + HPS): optimistic on change,
  // persist on blur. Mirrors the score cell change/commit pattern.
  const setLocalItem = (id: string, fields: Partial<ClassRecordItem>) => {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...fields } : i)));
  };

  /** Put an inline HPS cell back to the value the database last accepted. */
  const revertItemMax = (id: string) => {
    const saved = savedMaxScores.current[id];
    if (saved !== undefined) setLocalItem(id, { max_score: saved });
  };

  /** Highest score any learner already holds for an item, or null if none. */
  const highestEnteredScore = (itemId: string): number | null => {
    let highest: number | null = null;
    Object.values(scores).forEach((row) => {
      const v = row?.[itemId];
      if (v === null || v === undefined) return;
      if (highest === null || v > highest) highest = v;
    });
    return highest;
  };

  const commitItemField = async (
    id: string,
    field: "weight" | "max_score",
    value: number
  ) => {
    if (locked) return;
    if (field === "max_score") {
      if (!value || value <= 0) return; // HPS must be > 0
      // The other way into score > HPS: leave the scores alone and pull the
      // ceiling down under them.
      const highest = highestEnteredScore(id);
      if (highest !== null && value < highest) {
        toast.error(
          `A learner already scored ${highest} on this item — lower those scores before setting the highest possible score to ${value}.`
        );
        revertItemMax(id);
        return;
      }
    }
    const { error } = await supabase
      .from("sms_class_record_items")
      .update({ [field]: value })
      .eq("id", id);
    if (error) {
      toast.error(error.code === "23514" ? error.message : "Failed to save item.");
      if (field === "max_score") revertItemMax(id);
      return;
    }
    if (field === "max_score") savedMaxScores.current[id] = value;
    schedulePost();
  };

  const handleItemModalSave = async (values: {
    label: string;
    max_score: number;
  }): Promise<boolean> => {
    if (!itemModal) return false;
    if (itemModal.mode === "add") {
      return addItem(itemModal.block, values);
    }
    const highest = highestEnteredScore(itemModal.item.id);
    if (highest !== null && values.max_score < highest) {
      toast.error(
        `A learner already scored ${highest} on this item — lower those scores before setting the highest possible score to ${values.max_score}.`
      );
      return false;
    }
    return patchItem(itemModal.item.id, {
      label: values.label || null,
      max_score: values.max_score,
    });
  };

  const setLocalScore = (studentId: string, itemId: string, value: string) => {
    setScores((prev) => ({
      ...prev,
      [studentId]: {
        ...(prev[studentId] || {}),
        [itemId]: value === "" ? null : Number(value),
      },
    }));
  };

  /** Put a cell back to the value the database last accepted. */
  const revertScore = (studentId: string, itemId: string) => {
    const saved = savedScores.current[studentId]?.[itemId] ?? null;
    setScores((prev) => ({
      ...prev,
      [studentId]: { ...(prev[studentId] || {}), [itemId]: saved },
    }));
  };

  const persistScore = async (studentId: string, itemId: string) => {
    if (editLocked || !record) return;
    const raw = scores[studentId]?.[itemId];
    const value = raw === undefined ? null : raw;

    // A raw score above the item's Highest Possible Score pushes the whole
    // component over 100% (PS = SUM(raw)/SUM(max) × 100), and the inflated
    // Weighted Score then lands in the Initial and Term Grade. `max` on a
    // number input only governs the spinner — a typed value walks straight
    // past it — so the entry is refused here instead of being saved.
    const item = items.find((i) => i.id === itemId);
    if (value !== null) {
      const max = Number(item?.max_score ?? 0);
      if (!Number.isFinite(value) || value < 0 || value > max) {
        toast.error(
          `Score must be between 0 and ${max} — the highest possible score for ${
            item?.label || "this item"
          }.`
        );
        revertScore(studentId, itemId);
        return;
      }
    }

    // Unchanged cell (a blur without an edit): nothing to save.
    const saved = savedScores.current[studentId]?.[itemId] ?? null;
    const cellQueued = pendingCells.has(`${studentId}:${itemId}`);
    if (value === saved && !cellQueued) return;

    const keep = (lost: boolean) =>
      sync.enqueue(
        {
          recordId: String(record.id),
          itemId,
          studentId,
          rawScore: value,
          itemLabel: item?.label || `${item?.component ?? ""} item`,
        },
        { lost }
      );

    // Offline, or older scores still waiting: queue it behind them, so a
    // late-arriving older value can never overwrite this one.
    if (offline || sync.queued.length > 0) {
      if (await keep(offline)) return;
      toast.error("This browser cannot keep scores offline. The score was not saved.");
      revertScore(studentId, itemId);
      return;
    }

    const { error } = await supabase.from("sms_class_record_scores").upsert(
      {
        item_id: Number(itemId),
        student_id: Number(studentId),
        raw_score: value,
      },
      { onConflict: "item_id,student_id" }
    );
    if (error && isNetworkError(error)) {
      if (await keep(true)) return;
      toast.error("You are offline and this browser cannot keep scores. The score was not saved.");
      revertScore(studentId, itemId);
      return;
    }
    if (error) {
      // 23514 is the migration 162 trigger, whose message names the item and
      // its HPS — worth showing verbatim rather than the generic failure.
      toast.error(error.code === "23514" ? error.message : "Failed to save score.");
      revertScore(studentId, itemId);
      return;
    }
    savedScores.current = {
      ...savedScores.current,
      [studentId]: { ...(savedScores.current[studentId] || {}), [itemId]: value },
    };
    schedulePost();
  };

  const handlePrint = () => {
    if (!record) return;
    const subj = subjects.find(
      (s) => s.id === subjectId && s.section_id === sectionId
    );
    generateClassRecordPrint({
      schoolId,
      subjectName: subj?.name ?? "",
      sectionName: subj?.section_name ?? "",
      schoolYear,
      termLabel: periods.find((t) => t.value === term)?.label ?? "",
      teacherName: fullUser?.name ?? "",
      record,
      blockRows,
      items,
      students,
      scores,
      termPoints,
    }).catch(() => toast.error("Failed to generate printout."));
  };

  const sortByName = (gender: "male" | "female") => {
    setStudents((prev) => {
      const group = prev
        .filter((s) => learnerSexKey(s.gender) === gender)
        .sort((a, b) =>
          `${a.last_name}${a.first_name}`.localeCompare(
            `${b.last_name}${b.first_name}`
          )
        );
      const others = prev.filter((s) => learnerSexKey(s.gender) !== gender);
      return gender === "male" ? [...group, ...others] : [...others, ...group];
    });
  };

  // ----- render helpers -----------------------------------------------------
  const males = students.filter((s) => learnerSexKey(s.gender) === "male");
  const females = students.filter((s) => learnerSexKey(s.gender) === "female");
  // A learner with no recorded sex still gets a row to be scored in.
  const unspecified = students.filter(
    (s) => learnerSexKey(s.gender) === "unspecified"
  );
  // A record opened before migration 173 keeps resolving under the old rules,
  // so headings, transmutation and descriptors all follow the record's own
  // scheme rather than the current school year.
  const scheme = record ? schemeOf(record) : DEFAULT_GRADING_SCHEME;
  const layout = record ? layoutOf(record) : "standard";
  // One structure for both forms: a standard record's three weight columns are
  // synthesised into three blocks, a GMRC record reads its six from the table.
  const blocks = record ? blocksOf(record, blockRows) : [];
  const blockGroups = groupBlocks(blocks, scheme);
  // Only a nested form needs the extra component heading row above the blocks.
  const nested = hasNestedBlocks(blocks);
  const headerRowSpan = nested ? 4 : 3;
  const activePreset =
    record && layout === "standard"
      ? matchWeightPreset(
          Number(record.ww_weight),
          Number(record.pt_weight),
          Number(record.st_weight)
        )
      : null;
  const totalCols =
    1 + // names
    blocks.reduce((n, b) => n + blockColSpan(items, b), 0) +
    3; // initial, term, descriptor

  const withTermPoints = (studentId: string, grade: number) =>
    Math.min(MAX_FINAL_GRADE, grade + (termPoints[studentId] ?? 0));

  // The descriptor summary counts exactly what the Term Grade column shows:
  // the same helper on the same inputs, so the two cannot disagree. A learner
  // with nothing encoded is left out rather than counted as the lowest band —
  // an ungraded learner is not a failing one.
  const termGrades = record
    ? students
        .filter(
          (s) =>
            !!carried[s.id] ||
            items.some(
              (i) =>
                scores[s.id]?.[i.id] !== undefined &&
                scores[s.id]?.[i.id] !== null
            )
        )
        .map((s) =>
          carried[s.id] && postedGrades[s.id] != null
            ? postedGrades[s.id]
            : withTermPoints(s.id, termGrade(record, blocks, items, scores[s.id] || {}))
        )
    : [];

  /**
   * Learners whose Term Grade on screen is not what sms_grades holds — i.e.
   * not what the report card, SF9 and the student portal print for them.
   *
   * Posting runs automatically 1.5 s after an edit, so this is normally zero
   * and the warning never shows. It is not zero when that post failed, when
   * the page was closed before it fired, or when the grade was changed
   * afterwards in the grade entry table: cases where the class record and the
   * card genuinely say different things, and until now nothing on either
   * screen admitted it. A learner with nothing encoded is not counted — there
   * is no grade to post for them.
   */
  const unpostedLearners =
    record && !postPending && !posting
      ? students.filter((s) => {
          if (carried[s.id]) return false;
          if (!postableIds.has(s.id)) return false;
          const own = scores[s.id] || {};
          const encoded = items.some(
            (i) => own[i.id] !== undefined && own[i.id] !== null
          );
          if (!encoded) return false;
          const posted = postedGrades[s.id];
          return posted === undefined
            ? true
            : posted !== withTermPoints(s.id, termGrade(record, blocks, items, own));
        }).length
      : 0;

  if (validating) {
    return (
      <div className="flex items-center gap-2 py-8 text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Selectors */}
      <div className="flex flex-wrap gap-3">
        <div className="w-48">
          <label className="text-sm font-medium mb-1.5 block">School Year</label>
          <Select value={schoolYear} onValueChange={setSchoolYear}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {schoolYearOptions.map((y) => (
                <SelectItem key={y} value={y}>
                  {y}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-64">
          <label className="text-sm font-medium mb-1.5 block">
            Subject &amp; Section
          </label>
          <Select value={selectedSubject} onValueChange={setSelectedSubject}>
            <SelectTrigger>
              <SelectValue placeholder="Select subject" />
            </SelectTrigger>
            <SelectContent>
              {subjects.map((s) => {
                const component = learningAreaComponent(s);
                return (
                  <SelectItem
                    key={`${s.id}_${s.section_id}`}
                    value={`${s.id}_${s.section_id}`}
                  >
                    {s.name}
                    {component && (
                      <span className="text-muted-foreground">
                        ({component})
                      </span>
                    )}
                    <span>— {s.section_name}</span>
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
      </div>

      {!selectedSubject && (
        <p className="text-sm text-muted-foreground py-6">
          Select a subject and section to open its class record.
        </p>
      )}

      {selectedSubject && isGrade1 && (
        <div className="flex items-start gap-3 rounded-md border border-blue-200 bg-blue-50 p-4 dark:border-blue-900 dark:bg-blue-950/50">
          <Info className="h-4 w-4 mt-0.5 text-blue-600 dark:text-blue-400 shrink-0" />
          <div className="text-sm space-y-1">
            <p className="font-medium text-blue-900 dark:text-blue-200">
              Grade 1 uses the PACE form and the Progress Card
            </p>
            <p className="text-blue-800 dark:text-blue-300">
              Grade 1 learners are not given numeric grades. Rate each
              competency A&ndash;E on the PACE form; the Learner&apos;s Progress
              Report Card is printed from the same page.
            </p>
            <Link
              href={pacePageHref(sectionId, schoolYear)}
              className="inline-block font-medium text-blue-700 underline underline-offset-2 hover:text-blue-900 dark:text-blue-300"
            >
              Open PACE &amp; Progress Card &rarr;
            </Link>
          </div>
        </div>
      )}

      {selectedSubject && !isGrade1 && !isValid && (
        <p className="text-sm text-red-600 py-6">
          You are not assigned to this subject/section for {schoolYear}.
        </p>
      )}

      {selectedSubject && !isGrade1 && isValid && (
        <>
          {/* Term bar */}
          <div className="flex flex-wrap items-end gap-2 border-b pb-3">
            {periods.map((t) => (
              <button
                key={t.value}
                onClick={() => {
                  setView("term");
                  setTerm(t.value);
                }}
                className={`rounded-md px-4 py-2 text-sm font-semibold transition ${
                  view === "term" && term === t.value
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-foreground hover:bg-muted/70"
                }`}
              >
                {t.label}
                {!scheduleCoversPeriod(coveredPeriods, t.value) && " (view only)"}
              </button>
            ))}
            <button
              onClick={() => setView("final")}
              className={`rounded-md px-4 py-2 text-sm font-semibold transition ${
                view === "final"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground hover:bg-muted/70"
              }`}
            >
              Final Grade
            </button>

            {view === "term" && record && (
              <>
                <div className="ml-2 flex items-end gap-2">
                  <div>
                    <label className="text-[11px] text-muted-foreground block">
                      Start
                    </label>
                    <Input
                      type="date"
                      className="h-9 w-40"
                      value={record.term_start ?? ""}
                      disabled={locked}
                      onChange={(e) =>
                        patchRecord({ term_start: e.target.value || null })
                      }
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-muted-foreground block">
                      End
                    </label>
                    <Input
                      type="date"
                      className="h-9 w-40"
                      value={record.term_end ?? ""}
                      disabled={locked}
                      onChange={(e) =>
                        patchRecord({ term_end: e.target.value || null })
                      }
                    />
                  </div>
                </div>

                <div className="ml-auto flex items-center gap-2">
                  <Select
                    value={layout}
                    disabled={locked || changingLayout}
                    onValueChange={(value) =>
                      changeLayout(value as ClassRecordFormLayout)
                    }
                  >
                    <SelectTrigger className="h-9 w-56">
                      <SelectValue placeholder="Form" />
                    </SelectTrigger>
                    <SelectContent>
                      {CLASS_RECORD_FORM_LAYOUTS.map((f) => (
                        <SelectItem key={f.value} value={f.value}>
                          {f.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {layout === "standard" && (
                  <Select
                    value={activePreset?.id ?? "custom"}
                    disabled={locked}
                    onValueChange={(value) => {
                      const preset = weightPresets.find((p) => p.id === value);
                      if (!preset) return;
                      patchRecord({
                        ww_weight: preset.ww,
                        pt_weight: preset.pt,
                        st_weight: preset.st,
                      });
                    }}
                  >
                    <SelectTrigger className="h-9 w-52">
                      <SelectValue placeholder="Weights" />
                    </SelectTrigger>
                    <SelectContent>
                      {weightPresets.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.label}
                        </SelectItem>
                      ))}
                      {!activePreset && (
                        <SelectItem value="custom" disabled>
                          Custom weights
                        </SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                  )}

                  <div className="flex items-center gap-1">
                    {alwaysTransmutes(scheme) ? (
                      <span className="text-xs text-muted-foreground">
                        Transmuted (updated DepEd table)
                      </span>
                    ) : (
                      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={record.use_transmutation}
                          disabled={locked}
                          onChange={(e) =>
                            patchRecord({ use_transmutation: e.target.checked })
                          }
                        />
                        Transmute
                      </label>
                    )}
                    <button
                      type="button"
                      aria-label="How transmutation works"
                      className="text-muted-foreground hover:text-foreground"
                      onClick={() => setTransmuteInfoOpen(true)}
                    >
                      <HelpCircle className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {weightsValid(blocks) ? (
                    <Badge className="app__chip_success">
                      <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Weights: 100%
                    </Badge>
                  ) : (
                    <Badge variant="destructive">
                      <XCircle className="h-3.5 w-3.5 mr-1" /> Weights:{" "}
                      {totalWeight(blocks)}%
                    </Badge>
                  )}
                  {!readOnly && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => postGrades(record.id)}
                      disabled={posting || locked || !weightsValid(blocks)}
                    >
                      {posting ? (
                        <Loader2 className="h-4 w-4 animate-spin mr-1" />
                      ) : null}
                      Post Grades
                    </Button>
                  )}
                  {!readOnly && hasPostedGrades && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setUnpostOpen(true)}
                      disabled={posting || unposting || locked}
                      title="Remove this quarter's posted grades from the report card, SF9 and the student portal"
                    >
                      <Undo2 className="h-4 w-4 mr-1" /> Unpost Grades
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handlePrint}
                  >
                    <Printer className="h-4 w-4 mr-1" /> Print A4
                  </Button>
                </div>
              </>
            )}

            {wideScreen.available && (
              <Button
                size="sm"
                variant="outline"
                className="ml-auto"
                aria-pressed={wideScreen.wide}
                title={
                  wideScreen.wide
                    ? "Exit wide screen and bring the sidebar back"
                    : "Wide screen: hide the sidebar to fit more columns"
                }
                onClick={wideScreen.toggle}
              >
                {wideScreen.wide ? (
                  <Minimize2 className="h-4 w-4 mr-1" />
                ) : (
                  <Maximize2 className="h-4 w-4 mr-1" />
                )}
                {wideScreen.wide ? "Exit wide" : "Wide screen"}
              </Button>
            )}
          </div>

          {!editLocked && offline && (
            <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                <strong>You are offline.</strong>{" "}
                {sync.storageOk
                  ? "Keep encoding scores: they are kept on this device and sent automatically when the connection returns. Adding or editing items, weights, the form and posting are unavailable until then. Do not clear this browser's data before they are sent."
                  : "This browser cannot keep scores offline (its storage is blocked), so scores typed now will not be saved. Wait for the connection to return."}
                {sync.queued.length > 0 && (
                  <>
                    {" "}
                    <strong>
                      {queuedHere.length} score{queuedHere.length === 1 ? "" : "s"}
                    </strong>{" "}
                    waiting to be sent
                    {queuedElsewhere > 0 &&
                      `, plus ${queuedElsewhere} from another class record`}
                    .
                  </>
                )}
              </span>
            </div>
          )}

          {!offline && sync.queued.length > 0 && (
            <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
              Sending {sync.queued.length} score
              {sync.queued.length === 1 ? "" : "s"} kept while offline…
            </div>
          )}

          {sync.failed.length > 0 && (
            <div className="space-y-1 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">
              <p className="font-semibold">
                {sync.failed.length} score{sync.failed.length === 1 ? "" : "s"} kept
                offline could not be saved. Re-enter them if they are still needed.
              </p>
              {failedHere.map((f) => {
                const learner = students.find((st) => st.id === f.studentId);
                return (
                  <div key={f.key} className="flex items-center gap-2">
                    <span>
                      {learner ? learnerName(learner) : "A learner"} · {f.itemLabel} ·{" "}
                      {f.rawScore ?? "blank"} — {f.message}
                    </span>
                    <button
                      type="button"
                      className="ml-auto underline"
                      onClick={() => sync.dismiss(f.key)}
                    >
                      Dismiss
                    </button>
                  </div>
                );
              })}
              {failedElsewhere > 0 && (
                <div className="flex items-center gap-2">
                  <span>
                    {failedElsewhere} in another class record.
                  </span>
                  <button
                    type="button"
                    className="ml-auto underline"
                    onClick={() =>
                      sync.failed
                        .filter((f) => !failedHere.includes(f))
                        .forEach((f) => sync.dismiss(f.key))
                    }
                  >
                    Dismiss
                  </button>
                </div>
              )}
            </div>
          )}

          {termViewOnly && !readOnlyProp && (
            <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
              You are not scheduled for this subject in this term, so its class
              record is view-only. The teacher scheduled for it, or the section adviser,
              encodes and posts it.
            </div>
          )}

          {encodedBy && (
            <p className="text-xs text-muted-foreground">
              Encoded by {encodedBy}
            </p>
          )}

          {editLocked && !readOnly && (
            <p className="text-xs text-amber-600">
              Editing previous school-year records is disabled in Settings.
            </p>
          )}

          {view === "term" && record && autoPostPaused && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              <Undo2 className="h-4 w-4 shrink-0" />
              <span>
                This quarter&apos;s grades are <strong>not posted</strong>. The
                adviser, report card, SF9 and student portal show nothing from
                this class record, and editing scores will not post them. Click{" "}
                <strong>Post Grades</strong> when the scores are real.
              </span>
            </div>
          )}

          {view === "term" &&
            record &&
            !autoPostPaused &&
            !offline &&
            queuedHere.length === 0 &&
            unpostedLearners > 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                The Term Grade of{" "}
                <strong>
                  {unpostedLearners} learner{unpostedLearners === 1 ? "" : "s"}
                </strong>{" "}
                {unpostedLearners === 1 ? "is" : "are"} not what the report
                card, SF9 and the student portal are showing.{" "}
                {readOnly || locked
                  ? "The assigned teacher needs to post this record again."
                  : "Post the grades again to bring them together."}
              </span>
              {!readOnly && !locked && (
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-auto border-amber-400 bg-white hover:bg-amber-100"
                  onClick={() => postGrades(record.id)}
                  disabled={posting || !weightsValid(blocks)}
                >
                  {posting ? (
                    <Loader2 className="h-4 w-4 animate-spin mr-1" />
                  ) : null}
                  Post grades now
                </Button>
              )}
            </div>
          )}

          {view === "term" &&
            record &&
            blocks
              .filter((b) => !itemWeightsValid(items, b))
              .map((b) => (
                <p key={b.code} className="text-xs text-amber-600">
                  The {b.label} weights total {itemWeightTotal(items, b)}%, not
                  100%. The weighted score of each exam is still counted, but the
                  three columns will not add up to the PS beside them until the
                  weights are corrected.
                </p>
              ))}

          {view === "term" && record && nested && (
            <p className="text-xs text-muted-foreground">
              GMRC / Values Education form: Written Works and Performance Tasks
              are split into domains, each carrying its own weight. The form can
              only be changed while no score has been encoded.
            </p>
          )}

          {view === "final" ? (
            <FinalGradeView
              subjectId={subjectId}
              sectionId={sectionId}
              schoolYear={schoolYear}
              students={students}
              shsCurriculum={shsCurriculum}
              mapehComponent={selectedOption?.mapeh_component ?? null}
              readOnly={
                readOnlyProp ||
                (isPreviousYear && !settings.allow_edit_previous_school_year)
              }
            />
          ) : loading ? (
            <div className="flex items-center gap-2 py-8 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading class record…
            </div>
          ) : !record ? (
            <p className="text-sm text-muted-foreground py-8">
              The assigned teacher hasn&apos;t started this term&apos;s class
              record yet.
            </p>
          ) : (
            <div className="overflow-x-auto border rounded-md">
              <table className="text-sm border-collapse min-w-full">
                <thead>
                  {/* Component groups — only when blocks nest beneath them */}
                  {nested && (
                    <tr className="bg-muted/60">
                      <th
                        rowSpan={headerRowSpan}
                        className="border px-3 py-2 text-left align-bottom min-w-56 sticky left-0 bg-muted/60 z-10"
                      >
                        Learners&apos; Names
                      </th>
                      {blockGroups.map((g) => (
                        <th
                          key={g.component}
                          colSpan={g.blocks.reduce(
                            (n, b) => n + blockColSpan(items, b),
                            0
                          )}
                          className="border px-2 py-1.5 text-center font-semibold"
                        >
                          {g.title}
                        </th>
                      ))}
                      <th
                        rowSpan={headerRowSpan}
                        className="border px-2 py-2 text-center align-bottom w-20"
                      >
                        Initial Grade
                      </th>
                      <th
                        rowSpan={headerRowSpan}
                        className="border px-2 py-2 text-center align-bottom w-20 text-green-700"
                      >
                        Term Grade
                      </th>
                      <th
                        rowSpan={headerRowSpan}
                        className="border px-2 py-2 text-center align-bottom w-32"
                      >
                        Descriptor
                      </th>
                    </tr>
                  )}

                  {/* Block headers: label, weight, and Add item */}
                  <tr className="bg-muted/60">
                    {!nested && (
                      <th
                        rowSpan={headerRowSpan}
                        className="border px-3 py-2 text-left align-bottom min-w-56 sticky left-0 bg-muted/60 z-10"
                      >
                        Learners&apos; Names
                      </th>
                    )}
                    {blocks.map((b) => {
                      const span = blockColSpan(items, b);
                      return (
                        <th
                          key={b.code}
                          colSpan={span}
                          className="border px-2 py-1.5 text-center"
                        >
                          <div className="flex items-center justify-center gap-2 flex-wrap">
                            <span className="font-semibold">{b.label}</span>
                            <Input
                              type="number"
                              className="h-7 w-16 text-center"
                              value={b.weight}
                              disabled={locked}
                              onChange={(e) =>
                                setBlockWeight(b, Number(e.target.value || 0))
                              }
                            />
                            <span className="text-xs">%</span>
                            {!b.fixedItems && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7"
                                disabled={locked}
                                onClick={() => setItemModal({ mode: "add", block: b })}
                              >
                                <Plus className="h-3.5 w-3.5" /> Add item
                              </Button>
                            )}
                          </div>
                        </th>
                      );
                    })}
                    {!nested && (
                      <>
                        <th
                          rowSpan={headerRowSpan}
                          className="border px-2 py-2 text-center align-bottom w-20"
                        >
                          Initial Grade
                        </th>
                        <th
                          rowSpan={headerRowSpan}
                          className="border px-2 py-2 text-center align-bottom w-20 text-green-700"
                        >
                          Term Grade
                        </th>
                        <th
                          rowSpan={headerRowSpan}
                          className="border px-2 py-2 text-center align-bottom w-32"
                        >
                          Descriptor
                        </th>
                      </>
                    )}
                  </tr>

                  {/* Column index + remove item + TOTAL/PS/WS */}
                  <tr className="bg-muted/40 text-xs">
                    {blocks.map((b) => (
                      <FragmentCols
                        key={b.code}
                        block={b}
                        colItems={itemsOfBlock(items, b)}
                        locked={locked}
                        onRemove={requestRemoveItem}
                      />
                    ))}
                  </tr>

                  {/* Activity title (click to edit via modal) */}
                  <tr className="text-xs">
                    {blocks.map((b) => (
                      <FragmentTitle
                        key={b.code}
                        block={b}
                        colItems={itemsOfBlock(items, b)}
                        locked={locked}
                        onEdit={(item) =>
                          setItemModal({ mode: "edit", item, blockLabel: b.label })
                        }
                      />
                    ))}
                  </tr>

                  {/* Highest Possible Score */}
                  <tr className="bg-muted/30 text-xs">
                    <th className="border px-3 py-1 text-right italic font-normal sticky left-0 bg-muted/30 z-10">
                      Highest Possible Score
                    </th>
                    {blocks.map((b) => {
                      const colItems = itemsOfBlock(items, b);
                      return (
                        <FragmentHps
                          key={b.code}
                          block={b}
                          colItems={colItems}
                          maxTotal={maxTotalOf(colItems)}
                          locked={locked}
                          onMaxChange={(id, value) => setLocalItem(id, { max_score: value })}
                          onMaxCommit={(id, value) =>
                            commitItemField(id, "max_score", value)
                          }
                          onWeightChange={(id, value) => setLocalItem(id, { weight: value })}
                          onWeightCommit={(id, value) =>
                            commitItemField(id, "weight", value)
                          }
                        />
                      );
                    })}
                    <th className="border px-2 py-1 text-center">100</th>
                    <th className="border px-2 py-1 text-center text-green-700">100</th>
                    <th className="border px-2 py-1" />
                  </tr>
                </thead>

                <tbody>
                  <GenderHeader
                    label="MALE"
                    cols={totalCols}
                    onSort={() => sortByName("male")}
                  />
                  {males.map((s, idx) => (
                    <LearnerRow
                      key={s.id}
                      index={idx + 1}
                      student={s}
                      items={items}
                      record={record}
                      blocks={blocks}
                      studentScores={scores[s.id] || {}}
                      locked={editLocked || !!carried[s.id]}
                      pendingCells={pendingCells}
                      carriedFrom={carried[s.id]}
                      carriedGrade={postedGrades[s.id]}
                      addedPoints={termPoints[s.id] ?? 0}
                      onScore={setLocalScore}
                      onScoreCommit={persistScore}
                    />
                  ))}
                  <GenderHeader
                    label="FEMALE"
                    cols={totalCols}
                    onSort={() => sortByName("female")}
                  />
                  {females.map((s, idx) => (
                    <LearnerRow
                      key={s.id}
                      index={idx + 1}
                      student={s}
                      items={items}
                      record={record}
                      blocks={blocks}
                      studentScores={scores[s.id] || {}}
                      locked={editLocked || !!carried[s.id]}
                      pendingCells={pendingCells}
                      carriedFrom={carried[s.id]}
                      carriedGrade={postedGrades[s.id]}
                      addedPoints={termPoints[s.id] ?? 0}
                      onScore={setLocalScore}
                      onScoreCommit={persistScore}
                    />
                  ))}
                  {unspecified.length > 0 && (
                    <tr className="bg-muted/50">
                      <td colSpan={totalCols} className="border px-3 py-1.5 font-semibold">
                        UNSPECIFIED
                      </td>
                    </tr>
                  )}
                  {unspecified.map((s, idx) => (
                    <LearnerRow
                      key={s.id}
                      index={idx + 1}
                      student={s}
                      items={items}
                      record={record}
                      blocks={blocks}
                      studentScores={scores[s.id] || {}}
                      locked={editLocked || !!carried[s.id]}
                      pendingCells={pendingCells}
                      carriedFrom={carried[s.id]}
                      carriedGrade={postedGrades[s.id]}
                      addedPoints={termPoints[s.id] ?? 0}
                      onScore={setLocalScore}
                      onScoreCommit={persistScore}
                    />
                  ))}
                  {students.length === 0 && (
                    <tr>
                      <td
                        colSpan={totalCols}
                        className="border px-3 py-6 text-center text-muted-foreground"
                      >
                        No enrolled learners found for this section.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {record && students.length > 0 && (
            <DescriptorSummary
              grades={termGrades}
              scheme={scheme}
              learnerCount={students.length}
              label="Term grade descriptors"
            />
          )}
        </>
      )}

      <ClassRecordItemModal
        open={!!itemModal}
        onOpenChange={(open) => {
          if (!open) setItemModal(null);
        }}
        mode={itemModal?.mode ?? "add"}
        componentTitle={
          itemModal?.mode === "add"
            ? itemModal.block.label
            : (itemModal?.blockLabel ?? "")
        }
        initialLabel={itemModal?.mode === "edit" ? itemModal.item.label : ""}
        initialMaxScore={
          itemModal?.mode === "edit" ? Number(itemModal.item.max_score) : 10
        }
        onSave={handleItemModalSave}
      />

      <TransmutationInfoModal
        open={transmuteInfoOpen}
        onOpenChange={setTransmuteInfoOpen}
        scheme={scheme}
      />

      <ConfirmDialog
        open={!!removeTarget}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
        title="Remove item?"
        description={
          removeTarget &&
          students.some((s) => {
            const v = scores[s.id]?.[removeTarget.item.id];
            return v !== undefined && v !== null;
          })
            ? `"${removeTarget.item.label || "Untitled item"}" already has recorded scores for one or more learners. Removing it will permanently delete those scores.`
            : `Remove "${removeTarget?.item.label || "Untitled item"}"? This cannot be undone.`
        }
        confirmText="Remove"
        variant="destructive"
        onConfirm={confirmRemoveItem}
        loading={removing}
      />

      <ConfirmDialog
        open={unpostOpen}
        onOpenChange={setUnpostOpen}
        title="Unpost grades?"
        description={`This removes the ${Object.keys(postedGrades).filter((id) => !carried[id]).length} posted grade(s) for this subject and quarter from the adviser's view, the report card, SF9 and the student portal. Your scores in this class record are kept. Grades will not auto-post again until you click Post Grades. Carried-over grades of transferees are kept.`}
        confirmText="Unpost Grades"
        variant="destructive"
        onConfirm={unpostGrades}
        loading={unposting}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small presentational pieces
// ---------------------------------------------------------------------------
function FragmentCols({
  block,
  colItems,
  locked,
  onRemove,
}: {
  block: ClassRecordBlock;
  colItems: ClassRecordItem[];
  locked: boolean;
  onRemove: (item: ClassRecordItem) => void;
}) {
  const fixed = isWeightedBlock(block); // the Examinations columns are fixed
  return (
    <>
      {colItems.map((it, i) => (
        <th key={it.id} className="border px-1 py-1 text-center w-12">
          <div className="flex items-center justify-center gap-1">
            <span>{i + 1}</span>
            {!fixed && (
              <button
                type="button"
                onClick={() => onRemove(it)}
                disabled={locked}
                title="Remove item"
                className="text-muted-foreground hover:text-destructive disabled:pointer-events-none disabled:opacity-40"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </th>
      ))}
      {fixed ? (
        // The DepEd form prints one weighted score per exam here, where a
        // pooled block prints a TOTAL.
        colItems.map((it) => (
          <th
            key={`ws-${it.id}`}
            className="border px-1 py-1 text-center w-14 whitespace-nowrap"
          >
            WS {it.label}
          </th>
        ))
      ) : (
        <th className="border px-2 py-1 text-center w-14">TOTAL</th>
      )}
      <th className="border px-2 py-1 text-center w-12">PS</th>
      <th className="border px-2 py-1 text-center w-12">WS</th>
    </>
  );
}

function FragmentTitle({
  block,
  colItems,
  locked,
  onEdit,
}: {
  block: ClassRecordBlock;
  colItems: ClassRecordItem[];
  locked: boolean;
  onEdit: (item: ClassRecordItem) => void;
}) {
  if (isWeightedBlock(block)) {
    // Fixed exam columns: the name only. Their weights sit in the Highest
    // Possible Score row beneath the WS columns, as the DepEd form has them.
    return (
      <>
        {colItems.map((it) => (
          <th key={it.id} className="border px-1 py-1.5 align-middle w-16">
            <span className="text-[11px] font-semibold">{it.label}</span>
          </th>
        ))}
        {colItems.map((it) => (
          <th key={`ws-${it.id}`} className="border" />
        ))}
        <th className="border" />
        <th className="border" />
      </>
    );
  }

  return (
    <>
      {colItems.map((it) => (
        <th key={it.id} className="border p-0 align-bottom w-9">
          <button
            type="button"
            onClick={() => onEdit(it)}
            disabled={locked}
            title={it.label ? `${it.label} — click to edit` : "Untitled item — click to edit"}
            className="flex h-24 w-full items-center justify-center overflow-hidden whitespace-nowrap px-0.5 py-1.5 text-[11px] font-medium [writing-mode:vertical-rl] rotate-180 hover:bg-muted/60 disabled:hover:bg-transparent"
          >
            {it.label || "Untitled"}
          </button>
        </th>
      ))}
      <th className="border" />
      <th className="border" />
      <th className="border" />
    </>
  );
}

function FragmentHps({
  block,
  colItems,
  maxTotal,
  locked,
  onMaxChange,
  onMaxCommit,
  onWeightChange,
  onWeightCommit,
}: {
  block: ClassRecordBlock;
  colItems: ClassRecordItem[];
  maxTotal: number;
  locked: boolean;
  onMaxChange: (id: string, value: number) => void;
  onMaxCommit: (id: string, value: number) => void;
  onWeightChange: (id: string, value: number) => void;
  onWeightCommit: (id: string, value: number) => void;
}) {
  const weighted = isWeightedBlock(block);
  return (
    <>
      {colItems.map((it) =>
        // An exam's highest possible score is edited inline; a pooled column's
        // is set in the item dialog alongside its title.
        weighted ? (
          <th key={it.id} className="border px-1 py-1 text-center">
            <Input
              type="number"
              min={1}
              className="h-6 w-12 rounded px-1 text-center text-[11px] font-normal"
              value={Number(it.max_score)}
              disabled={locked}
              onChange={(e) => onMaxChange(it.id, Number(e.target.value || 0))}
              onBlur={(e) => onMaxCommit(it.id, Number(e.target.value || 0))}
              onWheel={(e) => e.currentTarget.blur()}
            />
          </th>
        ) : (
          <th
            key={it.id}
            className="border px-1 py-1 text-center text-[11px] font-normal"
          >
            {Number(it.max_score)}
          </th>
        )
      )}
      {weighted ? (
        colItems.map((it) => (
          <th key={`ws-${it.id}`} className="border px-1 py-1 text-center">
            <Input
              type="number"
              min={0}
              max={100}
              className="h-6 w-12 rounded px-1 text-center text-[11px] font-normal"
              value={Number(it.weight ?? 0)}
              disabled={locked}
              onChange={(e) => onWeightChange(it.id, Number(e.target.value || 0))}
              onBlur={(e) => onWeightCommit(it.id, Number(e.target.value || 0))}
              onWheel={(e) => e.currentTarget.blur()}
            />
          </th>
        ))
      ) : (
        <th className="border px-2 py-1 text-center">{maxTotal}</th>
      )}
      <th className="border px-2 py-1 text-center">100</th>
      <th className="border px-2 py-1 text-center">{block.weight}%</th>
    </>
  );
}

function GenderHeader({
  label,
  cols,
  onSort,
}: {
  label: string;
  cols: number;
  onSort: () => void;
}) {
  return (
    <tr className="bg-muted/50">
      <td colSpan={cols} className="border px-3 py-1.5 font-semibold">
        <div className="flex items-center gap-3">
          {label}
          <button
            onClick={onSort}
            className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground hover:text-foreground"
          >
            <ArrowDownAZ className="h-3.5 w-3.5" /> Sort A-Z
          </button>
        </div>
      </td>
    </tr>
  );
}


function LearnerRow({
  index,
  student,
  items,
  record,
  blocks,
  studentScores,
  locked,
  pendingCells,
  carriedFrom,
  carriedGrade,
  addedPoints,
  onScore,
  onScoreCommit,
}: {
  index: number;
  student: Student;
  items: ClassRecordItem[];
  record: ClassRecord;
  blocks: ClassRecordBlock[];
  studentScores: Record<string, number | null>;
  locked: boolean;
  /** `${studentId}:${itemId}` of scores kept offline, not yet sent. */
  pendingCells: Set<string>;
  carriedFrom?: string;
  carriedGrade?: number;
  /** Approved additional points on this term (240). */
  addedPoints: number;
  onScore: (studentId: string, itemId: string, value: string) => void;
  onScoreCommit: (studentId: string, itemId: string) => void;
}) {
  const scheme = schemeOf(record);
  const initial = initialGrade(blocks, items, studentScores);
  const term = Math.min(
    MAX_FINAL_GRADE,
    termGrade(record, blocks, items, studentScores) + addedPoints
  );
  const hasAnyScore = items.some(
    (i) => studentScores[i.id] !== undefined && studentScores[i.id] !== null
  );

  return (
    <tr className="hover:bg-muted/30">
      <td className="border px-3 py-1.5 sticky left-0 bg-background z-10 whitespace-nowrap">
        <span className="text-muted-foreground mr-1">{index}.</span>
        {learnerName(student)}
        {carriedFrom && (
          <span
            className="ml-2 rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-medium text-teal-800"
            title={`Term grade carried over from ${carriedFrom}. Edit it from the section page → Transferee Grades.`}
          >
            Carried
          </span>
        )}
      </td>

      {blocks.map((b) => {
        const colItems = itemsOfBlock(items, b);
        const ps = blockPS(items, b, studentScores);
        const ws = blockWS(items, b, studentScores);
        const rawTotal = rawTotalOf(colItems, studentScores);
        return (
          <FragmentScoreCells
            key={b.code}
            block={b}
            colItems={colItems}
            studentId={student.id}
            studentScores={studentScores}
            locked={locked}
            pendingCells={pendingCells}
            rawTotal={colItems.length ? rawTotal : null}
            ps={ps}
            ws={ws}
            onScore={onScore}
            onScoreCommit={onScoreCommit}
          />
        );
      })}

      <td className="border px-2 py-1 text-center">
        {carriedFrom ? "-" : hasAnyScore ? initial.toFixed(2) : "-"}
      </td>
      <td className="border px-2 py-1 text-center font-semibold text-green-700">
        {carriedFrom ? carriedGrade ?? "-" : hasAnyScore ? term : "-"}
        {!carriedFrom && hasAnyScore && addedPoints > 0 && (
          <span
            className="ml-1 text-xs font-normal"
            title="Approved additional points, included in the grade"
          >
            +{addedPoints}
          </span>
        )}
      </td>
      <td className="border px-2 py-1 text-center text-xs">
        {carriedFrom
          ? carriedGrade != null
            ? descriptor(carriedGrade, scheme)
            : "-"
          : hasAnyScore
            ? descriptor(term, scheme)
            : "-"}
      </td>
    </tr>
  );
}

function FragmentScoreCells({
  block,
  colItems,
  studentId,
  studentScores,
  locked,
  pendingCells,
  rawTotal,
  ps,
  ws,
  onScore,
  onScoreCommit,
}: {
  block: ClassRecordBlock;
  colItems: ClassRecordItem[];
  studentId: string;
  studentScores: Record<string, number | null>;
  locked: boolean;
  pendingCells: Set<string>;
  rawTotal: number | null;
  ps: number | null;
  ws: number | null;
  onScore: (studentId: string, itemId: string, value: string) => void;
  onScoreCommit: (studentId: string, itemId: string) => void;
}) {
  const weighted = isWeightedBlock(block);
  return (
    <>
      {colItems.map((it) => {
        const v = studentScores[it.id];
        // Flagged while typing; the commit in persistScore is what refuses it.
        const outOfRange =
          v !== null && v !== undefined && (v < 0 || v > Number(it.max_score));
        const pending = pendingCells.has(`${studentId}:${it.id}`);
        return (
          <td key={it.id} className="border p-0">
            <Input
              type="number"
              min={0}
              max={Number(it.max_score)}
              title={
                outOfRange
                  ? `Highest possible score is ${Number(it.max_score)}.`
                  : pending
                    ? "Kept on this device — not yet sent to the server."
                    : undefined
              }
              className={`h-8 w-12 rounded-none border-0 text-center px-0 ${
                outOfRange
                  ? "bg-red-50 text-red-600 font-semibold"
                  : pending
                    ? "bg-amber-50 italic"
                    : ""
              }`}
              value={v === undefined || v === null ? "" : v}
              disabled={locked}
              onChange={(e) => onScore(studentId, it.id, e.target.value)}
              onBlur={() => onScoreCommit(studentId, it.id)}
              onWheel={(e) => e.currentTarget.blur()}
            />
          </td>
        );
      })}
      {weighted ? (
        colItems.map((it) => {
          const w = itemWS(it, studentScores);
          return (
            <td
              key={`ws-${it.id}`}
              className="border px-2 py-1 text-center text-muted-foreground"
            >
              {w === null ? "" : w.toFixed(2)}
            </td>
          );
        })
      ) : (
        <td className="border px-2 py-1 text-center">{rawTotal ?? "-"}</td>
      )}
      <td className="border px-2 py-1 text-center">{ps === null ? "-" : ps.toFixed(0)}</td>
      <td className="border px-2 py-1 text-center">{ws === null ? "-" : ws.toFixed(2)}</td>
    </>
  );
}
