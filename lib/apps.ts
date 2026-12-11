import { createHash, createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { decrypt, encrypt, encryptionReady } from "./crypto";
import { getPool } from "./db";

/**
 * Connected app: a business connects its own CRM, Zapier, Make or n8n to its workspace.
 *  · Out: every new Instagram and WhatsApp message (both ways) is POSTed to the app's address, signed with the key.
 *  · In: the app replies through POST /api/v1/messages with the same key.
 * Messages are queued by a database trigger (migration 021) and sent by the job worker every few seconds.
 */
export type AppLink = { url: string; keyHint: string; lastOkAt: string | null; lastError: string | null };

// ---- the address -----------------------------------------------------------
// People type these addresses, so they must never reach our own network.
const PRIVATE4 = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) PRIVATE4.addSubnet(net, bits, "ipv4");
const PUBLIC6 = new BlockList(); PUBLIC6.addSubnet("2000::", 3, "ipv6");
const TUNNEL6 = new BlockList();
for (const [net, bits] of [["2001::", 32], ["2001:db8::", 32], ["2002::", 16]] as const) TUNNEL6.addSubnet(net, bits, "ipv6");

export function isPublicIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return !PRIVATE4.check(ip, "ipv4");
  return v === 6 && PUBLIC6.check(ip, "ipv6") && !TUNNEL6.check(ip, "ipv6");
}

/** A usable address, or why it isn't one. */
export function checkAppUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return { ok: false, error: "That isn't a web address. It should start with https://" }; }
  if (u.protocol !== "https:") return { ok: false, error: "The address must start with https://" };
  if (u.username || u.password || u.port || !u.hostname.includes(".") || u.hostname.endsWith(".") || isIP(u.hostname.replace(/^\[|\]$/g, "")) || u.href.length > 500)
    return { ok: false, error: "Use a normal public web address, like https://your-crm.com/webhook" };
  u.hash = "";
  return { ok: true, url: u.href };
}

/** DNS lookup that refuses private addresses at the moment of connecting, so a name can't be re-pointed at us later. */
const publicLookup: LookupFunction = (host, opts, cb) => {
  lookup(host, { ...opts, all: true }, (err, list) => {
    if (err) return cb(err, "", 0);
    if (!list.length || !list.every((a) => isPublicIp(a.address))) return cb(Object.assign(new Error("private address"), { code: "EPRIVATE" }), "", 0);
    if (opts.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
};

/** POST without following redirects. Resolves to the HTTP status, or a short reason. */
function post(url: string, body: string, headers: Record<string, string>): Promise<{ status: number } | { error: string }> {
  return new Promise((resolve) => {
    const req = request(url, { method: "POST", lookup: publicLookup, signal: AbortSignal.timeout(8000), headers: { ...headers, "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)), "User-Agent": "NextBizOne/1.0" } }, (res) => {
      resolve({ status: res.statusCode ?? 0 });
      res.destroy();
    });
    req.on("error", (e: NodeJS.ErrnoException) => resolve({ error:
      e.code === "EPRIVATE" ? "that address isn't public" : e.code === "ENOTFOUND" ? "that address doesn't exist" : e.name === "AbortError" || e.name === "TimeoutError" ? "it took too long to answer" : "couldn't reach it" }));
    req.end(body);
  });
}

/** X-NextBiz-Signature: t=<seconds>,v1=<hex HMAC-SHA256 of "<seconds>.<body>" with the key>. */
export function signApp(key: string, body: string, seconds: number): string {
  return `t=${seconds},v1=${createHmac("sha256", key).update(`${seconds}.${body}`).digest("hex")}`;
}
const send = (url: string, key: string, payload: unknown) => {
  const body = JSON.stringify(payload);
  return post(url, body, { "X-NextBiz-Signature": signApp(key, body, Math.floor(Date.now() / 1000)) });
};

// ---- connecting ------------------------------------------------------------
const hash = (key: string) => createHash("sha256").update(key).digest("hex");

export async function getAppLink(wsId: string): Promise<AppLink | null> {
  const r = (await getPool().query(`SELECT url, key_hint, last_ok_at, last_error FROM app_links WHERE workspace_id = $1`, [wsId])).rows[0];
  return r ? { url: r.url, keyHint: r.key_hint, lastOkAt: r.last_ok_at, lastError: r.last_error } : null;
}

/** Connect, or change the address. A new key comes back only when there was none, or when a new one is asked for. */
export async function saveAppLink(wsId: string, url: string, newKey: boolean): Promise<{ ok: true; key: string | null } | { ok: false; error: string }> {
  if (!encryptionReady()) return { ok: false, error: "Connecting apps isn't switched on for this server yet." };
  const p = getPool();
  if (!newKey && (await p.query(`UPDATE app_links SET url = $2, fails = 0, next_try_at = now(), last_error = NULL WHERE workspace_id = $1`, [wsId, url])).rowCount) return { ok: true, key: null };
  const key = `nbo_${randomBytes(32).toString("hex")}`;
  await p.query(
    `INSERT INTO app_links (workspace_id, url, key_hash, key_enc, key_hint) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (workspace_id) DO UPDATE SET url = EXCLUDED.url, key_hash = EXCLUDED.key_hash, key_enc = EXCLUDED.key_enc, key_hint = EXCLUDED.key_hint, fails = 0, next_try_at = now(), last_error = NULL`,
    [wsId, url, hash(key), encrypt(key), key.slice(-4)]);
  return { ok: true, key };
}

export async function removeAppLink(wsId: string): Promise<void> {
  const p = getPool();
  await p.query(`DELETE FROM app_links WHERE workspace_id = $1`, [wsId]);
  await p.query(`DELETE FROM app_events WHERE workspace_id = $1`, [wsId]);
}

/** Which workspace an /api/v1 key belongs to. Paused (revoked) workspaces have none. */
export async function workspaceForKey(header: string | null): Promise<string | null> {
  const key = header?.match(/^Bearer (nbo_[0-9a-f]{64})$/)?.[1];
  if (!key) return null;
  const { rows } = await getPool().query(
    `SELECT l.workspace_id FROM app_links l JOIN workspaces w ON w.id = l.workspace_id WHERE l.key_hash = $1 AND NOT COALESCE(w.revoked, false)`, [hash(key)]);
  return rows[0]?.workspace_id ?? null;
}

/** Send a test message and say in plain words how it went. */
export async function testAppLink(wsId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const l = (await getPool().query(`SELECT url, key_enc FROM app_links WHERE workspace_id = $1`, [wsId])).rows[0];
  const key = decrypt(l?.key_enc);
  if (!l || !key) return { ok: false, error: "Connect your app first." };
  const r = await send(l.url, key, { event: "test", created_at: new Date().toISOString() });
  const ok = "status" in r && r.status >= 200 && r.status < 300;
  await result(wsId, ok ? null : reason(r));
  return ok ? { ok: true } : { ok: false, error: `The test didn't arrive: ${reason(r)}.` };
}

// ---- sending messages out ----------------------------------------------------
const reason = (r: { status: number } | { error: string }) =>
  "error" in r ? r.error : r.status === 401 || r.status === 403 ? "your app didn't accept the key" : r.status === 404 ? "there is nothing at that address" : `your app answered with error ${r.status}`;

async function result(wsId: string, error: string | null): Promise<void> {
  await getPool().query(error
    ? `UPDATE app_links SET fails = fails + 1, last_error = $2, next_try_at = now() + LEAST(interval '30 minutes', interval '10 seconds' * power(2, LEAST(fails, 10))) WHERE workspace_id = $1`
    : `UPDATE app_links SET fails = 0, last_error = NULL, last_ok_at = now(), next_try_at = now() WHERE workspace_id = $1 AND $2::text IS NULL`, [wsId, error]);
}

/** What the connected app receives for one message, or null when there is nothing to send. */
export async function appEvent(wsId: string, channel: string, messageId: string): Promise<Record<string, unknown> | null> {
  const p = getPool();
  if (channel === "instagram") {
    const m = (await p.query(
      `SELECT nbo_ig_mid_key(m.mid) AS id, m.direction, m.origin, m.body, m.created_at, t.igsid, t.name, a.username AS account,
              COALESCE(t.username, (SELECT c.from_name FROM ig_comments c WHERE c.ig_account_id = m.ig_account_id AND c.from_id = t.igsid AND c.from_name <> '' ORDER BY c.created_at DESC LIMIT 1)) AS username
         FROM ig_messages m JOIN ig_threads t ON t.id = m.thread_id JOIN ig_accounts a ON a.id = m.ig_account_id
        WHERE m.id = $1 AND m.workspace_id = $2 AND m.status <> 'failed' AND m.mid NOT LIKE 'mock-%'`, [messageId, wsId])).rows[0]; // mock- = never really sent (account not connected)
    if (!m) return null;
    return {
      event: "message", channel, account: m.account, direction: m.direction,
      sent_by: m.direction === "in" ? "customer" : m.origin === "automation" ? "automation" : m.origin === "app" ? "team" : "phone_app",
      contact: { id: m.igsid, name: m.name, username: m.username, phone: null },
      message: { id: m.id, text: m.body || "[attachment]" }, created_at: new Date(m.created_at).toISOString(),
    };
  }
  const m = (await p.query(
    `SELECT COALESCE(m.wa_message_id, m.id::text) AS id, m.direction, m.body, m.raw, m.created_at, ct.wa_id, ct.name
       FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN contacts ct ON ct.id = c.contact_id
      WHERE m.id = $1 AND m.workspace_id = $2 AND COALESCE(m.status, '') <> 'failed'`, [messageId, wsId])).rows[0];
  if (!m) return null;
  return {
    event: "message", channel, account: null, direction: m.direction,
    sent_by: m.direction === "in" ? "customer" : m.raw?.automation ? "automation" : "team",
    contact: { id: m.wa_id, name: m.name, username: null, phone: m.wa_id },
    message: { id: m.id, text: m.body || "[attachment]" }, created_at: new Date(m.created_at).toISOString(),
  };
}

async function deliverFor(l: { workspace_id: string; url: string; key_enc: Buffer | null }): Promise<void> {
  const p = getPool(), key = decrypt(l.key_enc);
  if (!key) return result(l.workspace_id, "the key can't be read, make a new one");
  const { rows } = await p.query(`SELECT id, channel, message_id FROM app_events WHERE workspace_id = $1 ORDER BY id LIMIT 50`, [l.workspace_id]);
  for (const e of rows) {
    const payload = await appEvent(l.workspace_id, e.channel, e.message_id);
    if (payload) {
      const r = await send(l.url, key, payload);
      const ok = "status" in r && r.status >= 200 && r.status < 300;
      // "I can't use this one" (400, 409, 422…): sending it again won't help, so it must not hold up the rest
      const refused = "status" in r && r.status >= 400 && r.status < 500 && ![401, 403, 404, 408, 410, 429].includes(r.status);
      if (!ok && !refused) return result(l.workspace_id, reason(r));
      if (ok) await result(l.workspace_id, null);
    }
    await p.query(`DELETE FROM app_events WHERE id = $1`, [e.id]);
  }
}

let busy = false;
/** Send everything that is waiting. A failing app is tried again later and later, for up to two days. */
export async function deliverAppEvents(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const p = getPool();
    const { rows } = await p.query(
      `SELECT l.workspace_id, l.url, l.key_enc FROM app_links l JOIN workspaces w ON w.id = l.workspace_id
        WHERE l.next_try_at <= now() AND NOT COALESCE(w.revoked, false) AND EXISTS (SELECT 1 FROM app_events e WHERE e.workspace_id = l.workspace_id) LIMIT 20`);
    await Promise.all(rows.map((l) => deliverFor(l).catch(() => {})));
    if (rows.length) await p.query(`DELETE FROM app_events WHERE created_at < now() - interval '2 days'`);
  } catch { /* next round */ } finally { busy = false; }
}
