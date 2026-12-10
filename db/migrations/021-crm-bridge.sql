-- NextBiz CRM bridge (lib/crm.ts): which Instagram messages the CRM already has.
-- Only the first run marks the old messages as done (deploys run every migration again),
-- so old chats don't turn into new leads and later ones are never skipped.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'ig_messages' AND column_name = 'crm_at') THEN
    ALTER TABLE ig_messages ADD COLUMN crm_at timestamptz;
    UPDATE ig_messages SET crm_at = now();
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS ig_messages_crm_idx ON ig_messages (ig_account_id, created_at) WHERE crm_at IS NULL;
-- Meta gives one message two ids (send vs echo); this is the part they share. Same function as 020, so this also works without it.
CREATE OR REPLACE FUNCTION nbo_ig_mid_key(mid text) RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE s text; t text;
BEGIN
  -- ZA last: every Z in an id starts an escape, so undoing it earlier could create false ones
  s := rtrim(replace(replace(replace(replace(mid, 'ZB', '+'), 'ZC', '/'), 'ZD', '='), 'ZA', 'Z'), '=');
  t := convert_from(decode(s || repeat('=', (4 - length(s) % 4) % 4), 'base64'), 'UTF8');
  RETURN CASE WHEN t ~ '^(new_)?ig_dm_item:[0-9]+:IGMessageID:.' THEN 'ig:' || regexp_replace(t, '^.*IGMessageID:', '') ELSE mid END;
EXCEPTION WHEN OTHERS THEN RETURN mid;
END $$;
