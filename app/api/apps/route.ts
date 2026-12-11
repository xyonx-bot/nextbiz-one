import { NextResponse } from "next/server";
import { z } from "zod";
import { checkAppUrl, getAppLink, removeAppLink, saveAppLink, testAppLink } from "@/lib/apps";
import { allow, tooMany } from "@/lib/ratelimit";
import { getTenant, unauthorized } from "@/lib/tenant";

/** The app (CRM, Zapier, Make, n8n…) this workspace sends its messages to. */
const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET() {
  const t = await getTenant();
  if (!t) return unauthorized();
  return NextResponse.json({ ok: true, link: await getAppLink(t.wsId) }, noStore);
}

/** {url} connects or changes the address · {action:"key"} makes a new key · {action:"test"} sends a test. The key is shown only once. */
const Body = z.object({ url: z.string().max(500).optional(), action: z.enum(["key", "test"]).optional() });
export async function POST(req: Request) {
  const t = await getTenant();
  if (!t) return unauthorized();
  if (!allow(`apps:${t.wsId}`, 20, 300)) return tooMany();
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return NextResponse.json({ error: "Write the address of your app." }, { status: 400 });
  if (b.data.action === "test") {
    const r = await testAppLink(t.wsId);
    return NextResponse.json(r.ok ? { ok: true, link: await getAppLink(t.wsId) } : { error: r.error, link: await getAppLink(t.wsId) }, { status: r.ok ? 200 : 422, ...noStore });
  }
  let url = (await getAppLink(t.wsId))?.url ?? "";
  if (b.data.action !== "key") {
    const c = checkAppUrl(b.data.url ?? "");
    if (!c.ok) return NextResponse.json({ error: c.error }, { status: 400 });
    url = c.url;
  }
  if (!url) return NextResponse.json({ error: "Connect your app first." }, { status: 400 });
  const r = await saveAppLink(t.wsId, url, b.data.action === "key");
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 });
  return NextResponse.json({ ok: true, key: r.key, link: await getAppLink(t.wsId) }, noStore);
}

export async function DELETE() {
  const t = await getTenant();
  if (!t) return unauthorized();
  await removeAppLink(t.wsId);
  return NextResponse.json({ ok: true });
}
