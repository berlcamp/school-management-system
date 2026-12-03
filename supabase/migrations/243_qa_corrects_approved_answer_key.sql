-- ============================================================================
-- 243. QA keys / corrects an approved division exam's answer key;
--      an exam is approved only with its bubbled items keyed
-- ============================================================================
-- 194 froze an approved division exam down to its last answer-key row
-- (`can_edit_exam`: author only, draft / returned only), and 195 refuses to
-- reopen an exam once results are recorded against it. Both are right for the
-- questions. They also froze a key that was never finished: on production four
-- approved division exams had unkeyed bubbled items (one with 0 of 40 keyed and
-- results in 5 sections). Nobody could key them — not the author, not the
-- division office, not QA — and since the app refuses to scan before any item
-- is keyed, schools could not scan them either.
--
-- Part A: exam_correct_answer_key(exam, items, reason)
--   * QA only (`is_exam_qa()`: active type qa or super admin), on a DIVISION
--     exam that is APPROVED. Drafts and returned exams keep the author's path.
--   * Changes `correct_answer` only. Item count, choices per item and points
--     stay frozen — they are printed on sheets already in schools' hands.
--   * A letter must be one of the item's printed choices (A … choice_count).
--     Clearing a letter is refused: an approved exam's key only gains answers.
--   * A reason is required. Every call that changes something writes one
--     `correct_key` event to sms_exam_review_events naming each item changed
--     (old → new), so the exam's review history shows it.
--   * Saved results are re-scored by the app right after the call
--     (lib/utils/examRescore.ts), as after any key save; result rows are open
--     to authenticated (132), so that needs nothing here.
--
-- Part B: exam_review_decide refuses to APPROVE an exam whose key has an
--   unkeyed bubbled item — or no key at all. "Bubbled" = any key row that is
--   not inside a written-answer question (short_answer, completion,
--   modified_true_false, essay, identification), which the app deliberately
--   leaves unkeyed (deriveAnswerKeyFromQuestions). Body otherwise verbatim from
--   production's pg_get_functiondef (same signature, plain replace).
--   Exams already approved are not touched; QA keys them through Part A.
--
-- The events action CHECK gains 'correct_key'.
--
-- Two functions added, one replaced, one CHECK widened. No DML.
--
-- Read-only, after applying — approved division exams QA still has to key
-- (on production 2026-12-03: 395 all 40 items, 402 item 5, 411 all 40 items):
--   SELECT e.id, procurements.exam_unkeyed_items(e.id)
--     FROM procurements.sms_exams e
--    WHERE e.school_id IS NULL AND e.review_status = 'approved'
--      AND procurements.exam_unkeyed_items(e.id) <> '{}';
-- ============================================================================

SET search_path TO procurements, public;

-- ---------------------------------------------------------------------------
-- Events: new action
-- ---------------------------------------------------------------------------
ALTER TABLE procurements.sms_exam_review_events
  DROP CONSTRAINT IF EXISTS sms_exam_review_events_action_check;
ALTER TABLE procurements.sms_exam_review_events
  ADD CONSTRAINT sms_exam_review_events_action_check CHECK (action = ANY (ARRAY[
    'authorize', 'revoke', 'submit', 'withdraw', 'start_review',
    'approve', 'reject', 'reopen', 'set_level', 'correct_key'
  ]));

-- ---------------------------------------------------------------------------
-- Unkeyed bubbled items of an exam (empty array = fully keyed)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION procurements.exam_unkeyed_items(p_exam_id BIGINT)
RETURNS INTEGER[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = procurements, public AS $$
  SELECT COALESCE(array_agg(k.item_number ORDER BY k.item_number), '{}')
  FROM procurements.sms_exam_answer_keys k
  WHERE k.exam_id = p_exam_id
    AND NULLIF(btrim(k.correct_answer), '') IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM procurements.sms_exam_questions q
      WHERE q.exam_id = k.exam_id
        AND q.question_type NOT IN ('multiple_choice', 'true_false', 'matching')
        AND k.item_number BETWEEN q.item_number
                              AND q.item_number + GREATEST(COALESCE(q.item_count, 1), 1) - 1);
$$;

REVOKE ALL ON FUNCTION procurements.exam_unkeyed_items(BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION procurements.exam_unkeyed_items(BIGINT) TO authenticated;

-- ---------------------------------------------------------------------------
-- Part A: QA keys / corrects an approved division exam's answer key
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION procurements.exam_correct_answer_key(
  p_exam_id BIGINT, p_items JSONB, p_reason TEXT)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = procurements, public AS $$
DECLARE
  v_reason  TEXT := NULLIF(btrim(p_reason), '');
  v_exam    RECORD;
  v_item    JSONB;
  v_number  INTEGER;
  v_letter  TEXT;
  v_row     RECORD;
  v_changes TEXT[] := '{}';
BEGIN
  IF NOT procurements.is_exam_qa() THEN
    RAISE EXCEPTION 'Only a QA reviewer may correct an approved Division exam''s answer key.';
  END IF;

  SELECT e.id, e.school_id, e.review_status INTO v_exam
    FROM procurements.sms_exams e WHERE e.id = p_exam_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Exam % not found.', p_exam_id;
  END IF;
  IF v_exam.school_id IS NOT NULL THEN
    RAISE EXCEPTION 'Only a Division exam''s key is corrected here; a school exam is edited by its author.';
  END IF;
  IF v_exam.review_status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Only an approved exam''s key is corrected here; a draft or returned exam is edited by its author.';
  END IF;
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required to change an approved exam''s answer key.';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'No answer-key items were sent.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_number := (v_item ->> 'item_number')::INTEGER;
    v_letter := upper(NULLIF(btrim(v_item ->> 'correct_answer'), ''));

    SELECT k.id, k.correct_answer, k.choice_count INTO v_row
      FROM procurements.sms_exam_answer_keys k
     WHERE k.exam_id = p_exam_id AND k.item_number = v_number
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Item % is not on this exam''s answer key.', v_number;
    END IF;
    IF v_letter IS NULL THEN
      RAISE EXCEPTION 'Item %: an approved exam''s key cannot be cleared, only set.', v_number;
    END IF;
    IF length(v_letter) <> 1
       OR ascii(v_letter) NOT BETWEEN 65 AND 64 + v_row.choice_count THEN
      RAISE EXCEPTION 'Item %: % is not one of its % printed choices.',
        v_number, v_letter, v_row.choice_count;
    END IF;
    CONTINUE WHEN v_row.correct_answer IS NOT DISTINCT FROM v_letter;

    UPDATE procurements.sms_exam_answer_keys
       SET correct_answer = v_letter
     WHERE id = v_row.id;
    v_changes := v_changes || format('%s: %s → %s',
      v_number, COALESCE(v_row.correct_answer, '—'), v_letter);
  END LOOP;

  IF cardinality(v_changes) = 0 THEN
    RETURN 0;
  END IF;

  INSERT INTO procurements.sms_exam_review_events
    (entity_type, entity_id, actor_id, action, from_status, to_status, comment)
  VALUES ('exam', p_exam_id, procurements.exam_me_id(), 'correct_key',
          'approved', 'approved',
          v_reason || E'\n' || 'Items ' || array_to_string(v_changes, '; '));

  RETURN cardinality(v_changes);
END;
$$;

REVOKE ALL ON FUNCTION procurements.exam_correct_answer_key(BIGINT, JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION procurements.exam_correct_answer_key(BIGINT, JSONB, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- Part B: no approval with unkeyed bubbled items
-- (production body of 2026-12-03 + the key check before the transition)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION procurements.exam_review_decide(
  p_entity text, p_id bigint, p_decision text, p_comment text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'procurements', 'public'
AS $function$
DECLARE
  r RECORD;
  v_comment TEXT := NULLIF(btrim(p_comment), '');
  v_unkeyed INTEGER[];
BEGIN
  IF NOT procurements.is_exam_qa() THEN
    RAISE EXCEPTION 'Only a QA reviewer may review Division TOS and exams.';
  END IF;
  IF p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Decision must be approve or reject.';
  END IF;
  SELECT * INTO r FROM procurements.exam_review_load(p_entity, p_id);
  IF r.o_created_by = procurements.exam_me_id() THEN
    RAISE EXCEPTION 'You cannot review your own submission.';
  END IF;
  IF r.o_status NOT IN ('submitted', 'under_review') THEN
    RAISE EXCEPTION 'Only a submitted item can be decided (this one is %).', r.o_status;
  END IF;
  IF p_decision = 'reject' AND v_comment IS NULL THEN
    RAISE EXCEPTION 'A reason is required to return an item.';
  END IF;
  IF p_entity = 'exam' AND p_decision = 'approve' AND NOT EXISTS (
       SELECT 1 FROM procurements.sms_tos t
       WHERE t.id = r.o_tos_id AND t.school_id IS NULL AND t.review_status = 'approved') THEN
    RAISE EXCEPTION 'This exam does not reference an approved Division TOS.';
  END IF;
  -- 243: an exam is approved only with an answer key, every bubbled item keyed.
  IF p_entity = 'exam' AND p_decision = 'approve' THEN
    IF NOT EXISTS (SELECT 1 FROM procurements.sms_exam_answer_keys k WHERE k.exam_id = p_id) THEN
      RAISE EXCEPTION 'This exam has no answer key yet; return it so the author can key it.';
    END IF;
    v_unkeyed := procurements.exam_unkeyed_items(p_id);
    IF cardinality(v_unkeyed) > 0 THEN
      RAISE EXCEPTION 'The answer key is incomplete (not keyed: item %); return it so the author can key it.',
        array_to_string(v_unkeyed, ', ');
    END IF;
  END IF;

  PERFORM procurements.exam_review_transition(
    p_entity, p_id, p_decision, r.o_status,
    CASE p_decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END,
    v_comment, r.o_created_by);
END;
$function$;
