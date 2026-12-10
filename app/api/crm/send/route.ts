import { NextResponse } from "next/server";
import { z } from "zod";
import { crmAccount, crmAuthorized } from "@/lib/crm";
import { getPool } from "@/lib/db";
import { igSendDm, recordOutbound } from "@/lib/instagram";

/**
 * POST — a reply written in the NextBiz CRM, sent from our Instagram account (server to server, CRM_KEY).
 * Same contract as the inbox: 24-hour window enforced, and a person replying pauses automation for the chat.
 */
const Body = z.object({ thread: z.string().min(1).max(60), text: z.string().trim().min(1).max(1000) });

export async function POST(req: Request) {
  if (!crmAuthorized(req.headers.get("authorization"))) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return NextResponse.json({ error: "Message text is required (max 1000 characters)." }, { status: 400 });
  const acct = await crmAccount();
  if (!acct) return NextResponse.json({ error: "Instagram is not connected in NextBiz One." }, { status: 409 });
  const p = getPool();
  const t = (await p.query(`SELECT id, igsid, last_inbound_at FROM ig_threads WHERE ig_account_id = $1 AND igsid = $2`, [acct.id, b.data.thread])).rows[0];
  if (!t) return NextResponse.json({ error: "This chat was not found." }, { status: 404 });
  const hours = t.last_inbound_at ? (Date.now() - new Date(t.last_inbound_at).getTime()) / 3600000 : Infinity;
  if (hours >= 24) return NextResponse.json({ error: "Instagram only lets us reply within 24 hours of their last message." }, { status: 403 });
  const s = await igSendDm(acct.id, t.igsid, b.data.text);
  if (!s.ok) {
    await recordOutbound(acct.workspace_id, acct.id, t.id, `failed-${Date.now()}`, b.data.text, "app", "failed", s.error);
    return NextResponse.json({ error: s.error }, { status: 422 });
  }
  await recordOutbound(acct.workspace_id, acct.id, t.id, s.mid, b.data.text, "app", "sent");
  await p.query(`UPDATE ig_threads SET automation_paused = true, automation_paused_at = now(), last_read_at = now() WHERE id = $1`, [t.id]);
  const m = (await p.query(`UPDATE ig_messages SET crm_at = now() WHERE ig_account_id = $2 AND nbo_ig_mid_key(mid) = nbo_ig_mid_key($1) RETURNING nbo_ig_mid_key(mid) AS mid_key`, [s.mid, acct.id])).rows[0];
  return NextResponse.json({ ok: true, mid: m?.mid_key ?? s.mid });
}
