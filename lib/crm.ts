import { timingSafeEqual } from "node:crypto";
import { getPool } from "./db";
import { handoffActive } from "./handoff";
import { igSendDm, recordOutbound } from "./instagram";

/**
 * Bridge to the NextBiz CRM (crm.nextbizstudio.com), where our own callers work.
 *  · Every DM of OUR Instagram account is copied to the CRM, which turns people who write to us into leads.
 *  · The CRM may answer "ask them for their number" (its owner switches this on and writes the words there);
 *    then we send that text as an automation message.
 *  · The team's replies come back through /api/crm/send.
 * Only the account in CRM_IG_USERNAME is ever shared: a client's chats never leave their workspace.
 * Off unless CRM_URL, CRM_KEY and CRM_IG_USERNAME are all set (so beta and CI stay off). Never throws.
 */
const clean = (s: string | null | undefined) => (s ?? "").trim().replace(/^@/, "").toLowerCase();

export function crmConfig(env: Record<string, string | undefined> = process.env): { url: string; key: string; username: string } | null {
  const url = (env.CRM_URL ?? "").replace(/\/+$/, ""), key = env.CRM_KEY ?? "", username = clean(env.CRM_IG_USERNAME);
  return /^https:\/\//.test(url) && key.length >= 32 && username ? { url, key, username } : null;
}

/** Does this request carry the CRM's key? */
export function crmAuthorized(header: string | null, env: Record<string, string | undefined> = process.env): boolean {
  const cfg = crmConfig(env);
  if (!cfg) return false;
  const a = Buffer.from((header ?? "").replace(/^Bearer /, "")), b = Buffer.from(cfg.key);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Our connected account, when it is the one the CRM works with. */
export async function crmAccount(accountId?: string): Promise<{ id: string; workspace_id: string } | null> {
  const cfg = crmConfig();
  if (!cfg) return null;
  const { rows } = await getPool().query(
    `SELECT id, workspace_id FROM ig_accounts WHERE live AND lower(ltrim(username, '@')) = $1 AND ($2::uuid IS NULL OR id = $2) ORDER BY updated_at DESC LIMIT 1`,
    [cfg.username, accountId ?? null]);
  return rows[0] ?? null;
}

const ORIGIN: Record<string, string> = { automation: "bot", app: "team", ig_app: "phone" };
const running = new Set<string>();

/** Send the CRM every message it doesn't have yet. A message that fails stays waiting and goes with the next one. */
export async function crmSync(accountId: string): Promise<void> {
  const cfg = crmConfig();
  if (!cfg || running.has(accountId)) return;
  running.add(accountId);
  try {
    const acct = await crmAccount(accountId);
    if (!acct) return;
    const p = getPool();
    // a second and third round pick up what arrived (or what the bot sent) meanwhile
    for (let round = 0; round < 3; round++) {
      const { rows } = await p.query(
        `SELECT m.id, nbo_ig_mid_key(m.mid) AS mid_key, m.direction, m.origin, m.body, m.created_at, t.id AS thread_id, t.igsid, t.username, t.name, t.automation_paused, t.automation_paused_at
           FROM ig_messages m JOIN ig_threads t ON t.id = m.thread_id
          WHERE m.ig_account_id = $1 AND m.crm_at IS NULL AND m.status <> 'failed' AND m.created_at > now() - interval '2 days'
          ORDER BY m.created_at LIMIT 50`, [accountId]);
      if (!rows.length) return;
      for (const m of rows) {
        const r = await fetch(`${cfg.url}/api/intake/message`, {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.key}` }, signal: AbortSignal.timeout(10_000),
          body: JSON.stringify({
            thread: m.igsid, username: m.username ?? "", name: m.name ?? "", id: m.mid_key, text: m.body || "[attachment]", at: new Date(m.created_at).getTime(),
            dir: m.direction === "out" ? "out" : "in", origin: ORIGIN[m.origin as string] ?? "",
          }),
        });
        // 400 = the CRM can't use this message; trying again would not help
        if (!r.ok && r.status !== 400) { console.warn(`[crm] sync stopped: ${r.status}`); return; }
        await p.query(`UPDATE ig_messages SET crm_at = now() WHERE id = $1`, [m.id]);
        const ask = ((await r.json().catch(() => null)) as { ask?: string } | null)?.ask;
        if (ask && !handoffActive(m.automation_paused, m.automation_paused_at)) {
          const s = await igSendDm(accountId, m.igsid, ask);
          await recordOutbound(acct.workspace_id, accountId, m.thread_id, s.ok ? s.mid : `failed-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ask, "automation", s.ok ? "sent" : "failed", s.ok ? undefined : s.error);
        }
      }
    }
  } catch (e) {
    console.warn(`[crm] sync failed: ${e instanceof Error ? e.message : "unknown"}`);
  } finally { running.delete(accountId); }
}
