-- 021: connected apps (lib/apps.ts). A business can connect its own CRM, Zapier, Make or n8n:
-- new messages go out to its address, replies come in through /api/v1. Idempotent.
CREATE TABLE IF NOT EXISTS app_links (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  url text NOT NULL,
  key_hash text UNIQUE NOT NULL,        -- sha256 of the key: how /api/v1 finds the workspace
  key_enc bytea,                        -- the key itself, encrypted: signs what we send
  key_hint text NOT NULL DEFAULT '',    -- its last 4 characters, for the screen
  fails int NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL DEFAULT now(),
  last_ok_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- messages waiting to be sent to the connected app
CREATE TABLE IF NOT EXISTS app_events (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('instagram', 'whatsapp')),
  message_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_events_ws_idx ON app_events (workspace_id, id);

-- Every new message is queued here, whatever part of the app stored it. Old messages (history sync) are left out,
-- and a problem in here must never stop a message from being saved.
CREATE OR REPLACE FUNCTION nbo_app_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.created_at > now() - interval '1 day' AND EXISTS (SELECT 1 FROM app_links WHERE workspace_id = NEW.workspace_id) THEN
    INSERT INTO app_events (workspace_id, channel, message_id) VALUES (NEW.workspace_id, TG_ARGV[0], NEW.id);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS ig_messages_app_event ON ig_messages;
CREATE TRIGGER ig_messages_app_event AFTER INSERT ON ig_messages FOR EACH ROW EXECUTE FUNCTION nbo_app_event('instagram');
DROP TRIGGER IF EXISTS messages_app_event ON messages;
CREATE TRIGGER messages_app_event AFTER INSERT ON messages FOR EACH ROW EXECUTE FUNCTION nbo_app_event('whatsapp');

-- one id per Instagram message, whichever of Meta's two ids it was stored with (same function as 020)
CREATE OR REPLACE FUNCTION nbo_ig_mid_key(mid text) RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE s text; t text;
BEGIN
  -- ZA last: every Z in an id starts an escape, so undoing it earlier could create false ones
  s := rtrim(replace(replace(replace(replace(mid, 'ZB', '+'), 'ZC', '/'), 'ZD', '='), 'ZA', 'Z'), '=');
  t := convert_from(decode(s || repeat('=', (4 - length(s) % 4) % 4), 'base64'), 'UTF8');
  RETURN CASE WHEN t ~ '^(new_)?ig_dm_item:[0-9]+:IGMessageID:.' THEN 'ig:' || regexp_replace(t, '^.*IGMessageID:', '') ELSE mid END;
EXCEPTION WHEN OTHERS THEN RETURN mid;
END $$;
