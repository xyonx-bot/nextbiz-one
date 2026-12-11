import { NextResponse } from "next/server";
import { workspaceForKey } from "@/lib/apps";
import { getPool } from "@/lib/db";

/** GET — for connected apps: is my key good, and which channels does this business have? */
export async function GET(req: Request) {
  const ws = await workspaceForKey(req.headers.get("authorization"));
  if (!ws) return NextResponse.json({ error: "Wrong key." }, { status: 401 });
  const p = getPool();
  const ig = (await p.query(`SELECT username FROM ig_accounts WHERE workspace_id = $1 AND live ORDER BY updated_at DESC LIMIT 1`, [ws])).rows[0];
  const wa = (await p.query(`SELECT display_name FROM waba_connections WHERE workspace_id = $1 AND status = 'connected' ORDER BY created_at DESC LIMIT 1`, [ws])).rows[0];
  return NextResponse.json({ ok: true, instagram: ig ? { account: ig.username } : null, whatsapp: wa ? { account: wa.display_name } : null }, { headers: { "Cache-Control": "no-store" } });
}
