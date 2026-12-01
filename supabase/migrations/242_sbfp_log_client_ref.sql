-- ============================================================================
-- 242. SBFP monitoring entries can be filed offline without duplicates
-- ============================================================================
-- The SBFP Monitoring tab's four tools (Kitchens, Food Dispatch, Receiving &
-- Feeding, Hot Meals Quality — migration 220) are filled in at barangay
-- kitchens and feeding sites, where the connection drops. The app now keeps a
-- new entry on the device when it cannot be sent and sends it when the
-- connection returns (lib/offline/upsertQueue.ts).
--
-- An entry is an INSERT with no natural key, so a retry after a lost response
-- (the row was saved, the reply never arrived) would file it twice. Each new
-- entry therefore carries a `client_ref` made on the device, and the app sends
-- it as INSERT … ON CONFLICT (client_ref) DO NOTHING: the second attempt is a
-- no-op, and it needs no UPDATE rights.
--
--   * client_ref UUID, nullable, UNIQUE. NULLs are distinct, so every entry
--     filed before this (and any filed by an older copy of the app) keeps
--     NULL and nothing collides. Nothing is backfilled.
--   * No policy, trigger or function is touched: 220's insert policies, the
--     author stamp (sbfp_stamp_author), 221's switch and 222's sbfp_viewer
--     refusals apply to these inserts exactly as before.
--
-- Until this is applied the app detects the missing column and saves online
-- only, as it did before.
--
-- Four nullable columns and four UNIQUE constraints; no DML.
-- ============================================================================

SET search_path TO procurements, public;

ALTER TABLE procurements.sms_sbfp_kitchen_logs
  ADD COLUMN IF NOT EXISTS client_ref UUID;
ALTER TABLE procurements.sms_sbfp_dispatch_logs
  ADD COLUMN IF NOT EXISTS client_ref UUID;
ALTER TABLE procurements.sms_sbfp_receiving_logs
  ADD COLUMN IF NOT EXISTS client_ref UUID;
ALTER TABLE procurements.sms_sbfp_quality_responses
  ADD COLUMN IF NOT EXISTS client_ref UUID;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'sms_sbfp_kitchen_logs',
    'sms_sbfp_dispatch_logs',
    'sms_sbfp_receiving_logs',
    'sms_sbfp_quality_responses'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = format('procurements.%I', t)::regclass
         AND conname = t || '_client_ref_key'
    ) THEN
      EXECUTE format(
        'ALTER TABLE procurements.%I ADD CONSTRAINT %I UNIQUE (client_ref)',
        t, t || '_client_ref_key'
      );
    END IF;
  END LOOP;
END;
$$;

COMMENT ON COLUMN procurements.sms_sbfp_kitchen_logs.client_ref IS
  'Made on the device for a new entry, so a retried offline save is ON CONFLICT DO NOTHING (242). NULL for entries filed before.';
COMMENT ON COLUMN procurements.sms_sbfp_dispatch_logs.client_ref IS
  'Made on the device for a new entry, so a retried offline save is ON CONFLICT DO NOTHING (242). NULL for entries filed before.';
COMMENT ON COLUMN procurements.sms_sbfp_receiving_logs.client_ref IS
  'Made on the device for a new entry, so a retried offline save is ON CONFLICT DO NOTHING (242). NULL for entries filed before.';
COMMENT ON COLUMN procurements.sms_sbfp_quality_responses.client_ref IS
  'Made on the device for a new entry, so a retried offline save is ON CONFLICT DO NOTHING (242). NULL for entries filed before.';
