import { NextResponse } from "next/server";
import { z } from "zod";
import { workspaceForKey } from "@/lib/apps";
import { getPool } from "@/lib/db";
import { igSendDm, recordOutbound } from "@/lib/instagram";
import { allow, tooMany } from "@/lib/ratelimit";
import { getWaCreds, sendText } from "@/lib/wa-client";

/**
 * POST — a connected app replies to a customer. Same rules as the inbox: only to someone who wrote in the last 24 hours.
 * as "team" (default) pauses automation for that chat, like any human reply; as "automation" doesn't.
 */
const Body = z.object({
  channel: z.enum(["instagram", "whatsapp"]),
  to: z.string().min(1).max(60),
  text: z.string().trim().min(1).max(4096),
  as: z.enum(["team", "automation"]).default("team"),
}).refine((b) => b.channel === "whatsapp" || b.text.length <= 1000);

const no = (status: number, code: string, error: string) => NextResponse.json({ error, code }, { status });
const closed = (at: string | Date | null) => !at || Date.now() - new Date(at).getTime() >= 24 * 3600_000;

export async function POST(req: Request) {
  const ws = await workspaceForKey(req.headers.get("authorization"));
  if (!ws) return no(401, "wrong_key", "Wrong key.");
  if (!allow(`v1:${ws}`, 60, 60)) return tooMany();
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return no(400, "bad_request", "Send channel, to and text (Instagram: up to 1000 characters).");
  const b = parsed.data, p = getPool(), team = b.as === "team";

  if (b.channel === "instagram") {
    const t = (await p.query(
      `SELECT t.id, t.ig_account_id, t.igsid, t.last_inbound_at FROM ig_threads t JOIN ig_accounts a ON a.id = t.ig_account_id AND a.live
        WHERE t.workspace_id = $1 AND t.igsid = $2 ORDER BY t.last_inbound_at DESC NULLS LAST LIMIT 1`, [ws, b.to])).rows[0];
    if (!t) return no(404, "not_found", "This chat was not found.");
    if (closed(t.last_inbound_at)) return no(403, "window_closed", "Instagram only allows replies within 24 hours of their last message.");
    const s = await igSendDm(t.ig_account_id, t.igsid, b.text, team);
    if (!s.ok) {
      await recordOutbound(ws, t.ig_account_id, t.id, `failed-${Date.now()}`, b.text, team ? "app" : "automation", "failed", s.error);
      return no(422, "not_sent", s.error);
    }
    await recordOutbound(ws, t.ig_account_id, t.id, s.mid, b.text, team ? "app" : "automation", "sent");
    if (team) await p.query(`UPDATE ig_threads SET automation_paused = true, automation_paused_at = now(), last_read_at = now() WHERE id = $1`, [t.id]);
    const id = (await p.query(`SELECT nbo_ig_mid_key($1) AS id`, [s.mid])).rows[0].id;
    return NextResponse.json({ ok: true, id });
  }

  const c = (await p.query(
    `SELECT c.id, c.last_inbound_at, ct.wa_id FROM conversations c JOIN contacts ct ON ct.id = c.contact_id WHERE c.workspace_id = $1 AND ct.wa_id = $2`, [ws, b.to.replace(/\D/g, "")])).rows[0];
  if (!c) return no(404, "not_found", "This chat was not found.");
  if (closed(c.last_inbound_at)) return no(403, "window_closed", "WhatsApp only allows free replies within 24 hours of their last message.");
  const s = await sendText(await getWaCreds(ws), c.wa_id, b.text);
  if (!s.ok) return no(422, "not_sent", s.error);
  if (team) await p.query(`UPDATE conversations SET automation_paused = true, automation_paused_at = now() WHERE id = $1`, [c.id]);
  await p.query(
    `INSERT INTO messages (workspace_id, conversation_id, direction, wa_message_id, type, body, status, raw) VALUES ($1, $2, 'out', $3, 'text', $4, 'sent', $5::jsonb) ON CONFLICT DO NOTHING`,
    [ws, c.id, s.waMessageId, b.text, JSON.stringify(team ? {} : { automation: "app" })]);
  return NextResponse.json({ ok: true, id: s.waMessageId });
}
