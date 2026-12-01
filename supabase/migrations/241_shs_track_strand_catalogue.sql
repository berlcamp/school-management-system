-- ============================================================================
-- 241. SHS tracks and strands are a division-maintained list
-- ============================================================================
-- The Track & Strand submission (073) and every strand picker read four tracks
-- and twelve strands hard-coded in lib/constants/shs.ts, and
-- sms_report_track_strand_rows carried a CHECK admitting only those four
-- tracks. A new DepEd track or strand meant a code change and a migration.
--
-- Now the division office (active `super admin` / `division_admin`, the
-- sbfp_is_division_manager rule of 220) keeps the list at SDO Reports → Track &
-- Strand → Manage tracks & strands:
--   * sms_shs_tracks   (code, label, sort_order, is_active)
--   * sms_shs_strands  (code, track_code, label, sort_order, is_active)
-- Seeded with exactly the constants' list, codes unchanged, so nothing reads
-- differently on apply.
--
-- RULES
--   * A code never changes (guard trigger): sms_sections.strand (145) and the
--     submitted rows store it. Labels, order and the strand's track may change.
--   * Retire, never delete: no DELETE policy. A retired strand stays readable
--     so a report already submitted against it still prints its label.
--   * Codes stay TEXT, app-validated, as 145 chose: no FK from sections or
--     submitted rows to this list.
--   * A submitted row keeps the track it was saved under (073 stores it); it
--     follows a moved strand the next time the school saves the form. The
--     division report groups by strand, so its figures do not move.
--
-- The only change to an existing object is dropping
-- sms_report_track_strand_rows_track_check (verified on production as
-- CHECK (track = ANY (ARRAY['academic','tvl','sports','arts_design']))). It
-- only ever refused values, so dropping it cannot invalidate a row.
--
-- Pre-apply (read-only): every code already stored is in the seed below —
--   SELECT DISTINCT track, strand FROM procurements.sms_report_track_strand_rows;
--   SELECT DISTINCT strand FROM procurements.sms_sections WHERE strand IS NOT NULL;
-- (production on 2026-12-01: academic/stem, arts_design/arts_design,
--  sports/sports, tvl/tvl_he; sections abm, gas, humss, stem, tvl_afa,
--  tvl_he, tvl_ia, tvl_ict).
--
-- 222's restrictive sbfp_viewer policies are not added: the write policies
-- here admit only super admin / division_admin, so no view-only role
-- (sbfp_viewer, region_account) can write either table.
--
-- Only DML: the seed (ON CONFLICT DO NOTHING, so re-running never overwrites
-- a label the division has since edited).
-- ============================================================================

SET search_path TO procurements, public;

-- 1. Tables ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS procurements.sms_shs_tracks (
  code TEXT PRIMARY KEY CHECK (code ~ '^[a-z0-9_]+$'),
  label TEXT NOT NULL CHECK (btrim(label) <> ''),
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS procurements.sms_shs_strands (
  code TEXT PRIMARY KEY CHECK (code ~ '^[a-z0-9_]+$'),
  track_code TEXT NOT NULL
    REFERENCES procurements.sms_shs_tracks(code) ON DELETE RESTRICT,
  label TEXT NOT NULL CHECK (btrim(label) <> ''),
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shs_strands_track
  ON procurements.sms_shs_strands (track_code);

-- 2. Codes never change; updated_at follows edits ------------------------------
CREATE OR REPLACE FUNCTION procurements.sms_shs_catalogue_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = procurements, public
AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION 'A track or strand code cannot be changed (sections and submitted reports store it). Edit the label instead.'
      USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sms_shs_tracks_guard ON procurements.sms_shs_tracks;
CREATE TRIGGER sms_shs_tracks_guard
  BEFORE UPDATE ON procurements.sms_shs_tracks
  FOR EACH ROW EXECUTE FUNCTION procurements.sms_shs_catalogue_guard();

DROP TRIGGER IF EXISTS sms_shs_strands_guard ON procurements.sms_shs_strands;
CREATE TRIGGER sms_shs_strands_guard
  BEFORE UPDATE ON procurements.sms_shs_strands
  FOR EACH ROW EXECUTE FUNCTION procurements.sms_shs_catalogue_guard();

-- 3. RLS: everyone signed in reads; the division office writes ---------------
CREATE OR REPLACE FUNCTION procurements.sms_shs_catalogue_may_edit()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = procurements, public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM procurements.sms_users u
     WHERE u.user_id = auth.uid()
       AND u.is_active
       AND u.type IN ('super admin', 'division_admin')
  );
$$;

REVOKE ALL ON FUNCTION procurements.sms_shs_catalogue_may_edit() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION procurements.sms_shs_catalogue_may_edit() TO authenticated;

ALTER TABLE procurements.sms_shs_tracks ENABLE ROW LEVEL SECURITY;
ALTER TABLE procurements.sms_shs_strands ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "shs_tracks_select" ON procurements.sms_shs_tracks;
CREATE POLICY "shs_tracks_select" ON procurements.sms_shs_tracks
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "shs_tracks_insert" ON procurements.sms_shs_tracks;
CREATE POLICY "shs_tracks_insert" ON procurements.sms_shs_tracks
  FOR INSERT TO authenticated
  WITH CHECK (procurements.sms_shs_catalogue_may_edit());
DROP POLICY IF EXISTS "shs_tracks_update" ON procurements.sms_shs_tracks;
CREATE POLICY "shs_tracks_update" ON procurements.sms_shs_tracks
  FOR UPDATE TO authenticated
  USING (procurements.sms_shs_catalogue_may_edit())
  WITH CHECK (procurements.sms_shs_catalogue_may_edit());

DROP POLICY IF EXISTS "shs_strands_select" ON procurements.sms_shs_strands;
CREATE POLICY "shs_strands_select" ON procurements.sms_shs_strands
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "shs_strands_insert" ON procurements.sms_shs_strands;
CREATE POLICY "shs_strands_insert" ON procurements.sms_shs_strands
  FOR INSERT TO authenticated
  WITH CHECK (procurements.sms_shs_catalogue_may_edit());
DROP POLICY IF EXISTS "shs_strands_update" ON procurements.sms_shs_strands;
CREATE POLICY "shs_strands_update" ON procurements.sms_shs_strands
  FOR UPDATE TO authenticated
  USING (procurements.sms_shs_catalogue_may_edit())
  WITH CHECK (procurements.sms_shs_catalogue_may_edit());
-- No DELETE policy: a track or strand is retired (is_active = false), never deleted.

GRANT SELECT, INSERT, UPDATE ON procurements.sms_shs_tracks TO authenticated;
GRANT SELECT, INSERT, UPDATE ON procurements.sms_shs_strands TO authenticated;

-- 4. Seed: the list lib/constants/shs.ts carried, codes unchanged -------------
INSERT INTO procurements.sms_shs_tracks (code, label, sort_order) VALUES
  ('academic', 'Academic', 1),
  ('tvl', 'TVL', 2),
  ('sports', 'Sports', 3),
  ('arts_design', 'Arts & Design', 4)
ON CONFLICT (code) DO NOTHING;

INSERT INTO procurements.sms_shs_strands (code, track_code, label, sort_order) VALUES
  ('stem', 'academic', 'STEM', 1),
  ('abm', 'academic', 'ABM', 2),
  ('humss', 'academic', 'HUMSS', 3),
  ('gas', 'academic', 'GAS', 4),
  ('pbm', 'academic', 'Pre-Baccalaureate Maritime', 5),
  ('tvl_he', 'tvl', 'TVL – Home Economics', 1),
  ('tvl_ict', 'tvl', 'TVL – ICT', 2),
  ('tvl_ia', 'tvl', 'TVL – Industrial Arts', 3),
  ('tvl_afa', 'tvl', 'TVL – Agri-Fishery Arts', 4),
  ('tvl_maritime', 'tvl', 'TVL – Maritime', 5),
  ('sports', 'sports', 'Sports', 1),
  ('arts_design', 'arts_design', 'Arts & Design', 1)
ON CONFLICT (code) DO NOTHING;

-- 5. Submitted rows may carry any track in the list ---------------------------
ALTER TABLE procurements.sms_report_track_strand_rows
  DROP CONSTRAINT IF EXISTS sms_report_track_strand_rows_track_check;
