-- ============================================================================
-- 244 — Sidebar Menu visibility: hide a menu link for everyone
-- ============================================================================
--
-- Role Permissions (232) hides a page per staff type. This is the one switch a
-- super admin flips to hide a menu link for EVERY role at once, at Division
-- Office → Module Settings (`/division/module-settings#sidebar-menu`).
--
-- `sms_menu_visibility` holds one row per hidden page; **no row = shown**, so
-- nothing changes on apply and "show again" is a DELETE. `item_key` is the
-- page's URL, app-validated against the menu catalogue (`menuCatalogue()` in
-- lib/nav/buildNavSections.ts, the same list Role Permissions offers), per the
-- 119/132/232 precedent. Home, the Help Desk, Users, Schools, Module Settings
-- and Role Permissions are not in that catalogue, so the super admin cannot
-- hide the way back to this switch.
--
-- A hidden link is dropped from every role's sidebar and its page is refused by
-- `MenuAccessGuard`, whatever Role Permissions says — hidden here wins over a
-- per-type "on". The super admin still sees the link, marked Hidden. The SBFP
-- Viewer's fixed two-page menu (222) is not affected.
-- **Menu and page only** — RLS is unchanged, exactly as 232.
--
-- SELECT open to authenticated (every user reads it to draw the menu); writes
-- by the active super admin only, through 232's
-- `sms_role_menu_actor_is_super_admin` (requires 232). 222's three RESTRICTIVE
-- sbfp_viewer policies are added, as 232 did.
--
-- One table, one function, no DML. Tests: supabase/tests/244_menu_visibility.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS procurements.sms_menu_visibility (
  item_key   TEXT PRIMARY KEY CHECK (item_key LIKE '/%'),
  hidden_by  BIGINT REFERENCES procurements.sms_users(id) ON DELETE SET NULL,
  hidden_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE procurements.sms_menu_visibility ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON procurements.sms_menu_visibility FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON procurements.sms_menu_visibility TO authenticated;
GRANT ALL ON procurements.sms_menu_visibility TO service_role;

DROP POLICY IF EXISTS menu_visibility_select ON procurements.sms_menu_visibility;
CREATE POLICY menu_visibility_select ON procurements.sms_menu_visibility
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS menu_visibility_insert ON procurements.sms_menu_visibility;
CREATE POLICY menu_visibility_insert ON procurements.sms_menu_visibility
  FOR INSERT TO authenticated
  WITH CHECK (procurements.sms_role_menu_actor_is_super_admin());

DROP POLICY IF EXISTS menu_visibility_update ON procurements.sms_menu_visibility;
CREATE POLICY menu_visibility_update ON procurements.sms_menu_visibility
  FOR UPDATE TO authenticated
  USING (procurements.sms_role_menu_actor_is_super_admin())
  WITH CHECK (procurements.sms_role_menu_actor_is_super_admin());

DROP POLICY IF EXISTS menu_visibility_delete ON procurements.sms_menu_visibility;
CREATE POLICY menu_visibility_delete ON procurements.sms_menu_visibility
  FOR DELETE TO authenticated
  USING (procurements.sms_role_menu_actor_is_super_admin());

-- Hide (p_hidden TRUE) or show again (FALSE = delete the row) one page.
-- SECURITY INVOKER: the policies above decide; the check here only turns a
-- silent no-op into a message.
CREATE OR REPLACE FUNCTION procurements.menu_visibility_set(p_item_key TEXT, p_hidden BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'procurements', 'public'
AS $$
DECLARE
  v_actor BIGINT;
BEGIN
  IF NOT procurements.sms_role_menu_actor_is_super_admin() THEN
    RAISE EXCEPTION 'Only a super admin may hide or show menu items.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_item_key IS NULL OR p_hidden IS NULL THEN
    RAISE EXCEPTION 'A page and a setting are required.' USING ERRCODE = 'check_violation';
  END IF;

  IF p_hidden THEN
    SELECT u.id INTO v_actor FROM procurements.sms_users u
    WHERE u.user_id = auth.uid() LIMIT 1;
    INSERT INTO procurements.sms_menu_visibility (item_key, hidden_by, hidden_at)
    VALUES (p_item_key, v_actor, now())
    ON CONFLICT (item_key) DO UPDATE
      SET hidden_by = EXCLUDED.hidden_by, hidden_at = EXCLUDED.hidden_at;
  ELSE
    DELETE FROM procurements.sms_menu_visibility WHERE item_key = p_item_key;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION procurements.menu_visibility_set(TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION procurements.menu_visibility_set(TEXT, BOOLEAN) TO authenticated;

-- 222's write refusal for the SBFP Viewer -------------------------------------
DROP POLICY IF EXISTS sbfp_viewer_no_insert ON procurements.sms_menu_visibility;
CREATE POLICY sbfp_viewer_no_insert ON procurements.sms_menu_visibility AS RESTRICTIVE
  FOR INSERT TO authenticated WITH CHECK (NOT (SELECT procurements.sms_actor_is_sbfp_viewer()));
DROP POLICY IF EXISTS sbfp_viewer_no_update ON procurements.sms_menu_visibility;
CREATE POLICY sbfp_viewer_no_update ON procurements.sms_menu_visibility AS RESTRICTIVE
  FOR UPDATE TO authenticated USING (NOT (SELECT procurements.sms_actor_is_sbfp_viewer()));
DROP POLICY IF EXISTS sbfp_viewer_no_delete ON procurements.sms_menu_visibility;
CREATE POLICY sbfp_viewer_no_delete ON procurements.sms_menu_visibility AS RESTRICTIVE
  FOR DELETE TO authenticated USING (NOT (SELECT procurements.sms_actor_is_sbfp_viewer()));
