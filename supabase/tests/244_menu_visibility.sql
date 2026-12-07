-- Tests for migration 244. One transaction, rolled back.
-- Run: psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -X -v ON_ERROR_STOP=1 -f supabase/tests/244_menu_visibility.sql
BEGIN;

DO $$
DECLARE
  v_super procurements.sms_users%ROWTYPE;
  v_head  procurements.sms_users%ROWTYPE;
  v_n     INT;
BEGIN
  SELECT * INTO v_super FROM procurements.sms_users
  WHERE type = 'super admin' AND is_active AND user_id IS NOT NULL LIMIT 1;
  SELECT * INTO v_head FROM procurements.sms_users
  WHERE type = 'school_head' AND is_active AND user_id IS NOT NULL LIMIT 1;

  DELETE FROM procurements.sms_menu_visibility;

  -- Super admin hides, re-hides (idempotent) and shows again.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_super.user_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  PERFORM procurements.menu_visibility_set('/books/allocations', true);
  PERFORM procurements.menu_visibility_set('/books/allocations', true);
  PERFORM procurements.menu_visibility_set('/teacher/mps', true);
  SELECT count(*) INTO v_n FROM procurements.sms_menu_visibility;
  IF v_n <> 2 THEN RAISE EXCEPTION 'FAIL hide: % rows', v_n; END IF;

  PERFORM procurements.menu_visibility_set('/teacher/mps', false);
  SELECT count(*) INTO v_n FROM procurements.sms_menu_visibility;
  IF v_n <> 1 THEN RAISE EXCEPTION 'FAIL show: % rows', v_n; END IF;

  BEGIN
    PERFORM procurements.menu_visibility_set('no-slash', true);
    RAISE EXCEPTION 'FAIL: key without slash accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  RESET ROLE;

  -- A school head reads but cannot write.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_head.user_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO v_n FROM procurements.sms_menu_visibility;
  IF v_n <> 1 THEN RAISE EXCEPTION 'FAIL read as head: % rows', v_n; END IF;
  BEGIN
    PERFORM procurements.menu_visibility_set('/teacher/mps', true);
    RAISE EXCEPTION 'FAIL: head hid a page';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO procurements.sms_menu_visibility (item_key) VALUES ('/teacher/mps');
    RAISE EXCEPTION 'FAIL: head inserted directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  DELETE FROM procurements.sms_menu_visibility;
  RESET ROLE;
  SELECT count(*) INTO v_n FROM procurements.sms_menu_visibility;
  IF v_n <> 1 THEN RAISE EXCEPTION 'FAIL: head deleted a row (% left)', v_n; END IF;

  RAISE NOTICE 'PASS 244_menu_visibility';
END;
$$;

ROLLBACK;
