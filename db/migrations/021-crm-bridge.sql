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
