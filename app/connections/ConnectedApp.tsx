"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import type { AppLink } from "@/lib/apps";

/** "Your CRM and other apps": copy new messages to the business's own tool, and let it reply. */
const EXAMPLE = `{
  "event": "message",
  "channel": "instagram",
  "direction": "in",
  "sent_by": "customer",
  "contact": { "id": "178...", "name": "Asha", "username": "asha", "phone": null },
  "message": { "id": "...", "text": "Price?" },
  "created_at": "2026-12-11T10:00:00.000Z"
}`;
type Reply = { ok?: boolean; error?: string; key?: string | null; link?: AppLink | null };

export function ConnectedApp() {
  const [link, setLink] = useState<AppLink | null | undefined>(undefined);
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState("");
  const [ask, setAsk] = useState<"" | "key" | "off">("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { fetch("/api/apps", { cache: "no-store" }).then((r) => r.json()).then((d: Reply) => { setLink(d.link ?? null); setUrl(d.link?.url ?? ""); }).catch(() => setLink(null)); }, []);

  async function go(what: string, method: string, body: object | null, done: string) {
    setBusy(what); setNote(null); setAsk("");
    const d: Reply = await fetch("/api/apps", { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json()).catch(() => ({ error: "Couldn't save. Check your internet and try again." }));
    setBusy("");
    if (d.link !== undefined) { setLink(d.link); setUrl(d.link?.url ?? ""); }
    if (d.key) setKey(d.key);
    if (method === "DELETE" && d.ok) { setLink(null); setUrl(""); setKey(""); }
    setNote(d.ok ? { ok: true, text: done } : { ok: false, text: d.error ?? "That didn't work. Try again." });
  }
  const state = !link ? null : link.lastError ? { cls: "warn", text: "Not answering" } : link.lastOkAt ? { cls: "ok", text: "Working" } : { cls: "neutral", text: "No message yet" };

  return (
    <section id="apps" className="card cc" data-state={link ? "on" : "ready"} data-testid="cc-apps">
      <div className="cc-h">
        <span className="icon-tile lg grape"><Icon name="plugs-connected" /></span>
        <span className="grow"><b>Your CRM and other apps</b><small>Send every new Instagram and WhatsApp message to your CRM, Zapier, Make or n8n, and reply from there</small></span>
        {state && <span className={`pill sm ${state.cls}`}>{state.text}</span>}
      </div>
      <form className="cc-f" onSubmit={(e) => { e.preventDefault(); if (url.trim() && !busy) void go("save", "POST", { url }, link ? "Address changed" : "Connected. Copy your key now"); }}>
        <input className="input grow" style={{ flex: 1, minWidth: 220 }} type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-crm.com/webhook" aria-label="Web address of your app" disabled={link === undefined} data-testid="apps-url" />
        {(!link || url.trim() !== link.url) && <button className="btn btn-soft" disabled={!!busy || !url.trim()} data-testid="apps-save">{busy === "save" ? "Saving…" : link ? "Change" : "Connect"}</button>}
      </form>
      {key && (
        <div className="cc-f" style={{ paddingTop: 0 }}>
          <div className="note warn cc-note"><Icon name="key" /><span className="grow"><b>Copy this key into your app now.</b> It shows only once. Anyone who has it can read your new messages and reply as you.<br /><code className="mono" style={{ overflowWrap: "anywhere" }} data-testid="apps-key">{key}</code></span>
            <button type="button" className="btn btn-soft btn-sm" onClick={() => navigator.clipboard.writeText(key).then(() => setNote({ ok: true, text: "Key copied" }), () => setNote({ ok: false, text: "Couldn't copy. Select the key and copy it." }))}><Icon name="copy" />Copy</button></div>
        </div>
      )}
      {note && <div className="cc-f" style={{ paddingTop: 0 }}><div className={`note cc-note ${note.ok ? "ok" : "bad"}`} role="status"><Icon name={note.ok ? "check-circle" : "warning-circle"} /><span>{note.text}</span></div></div>}
      {link?.lastError && !note && <div className="cc-f" style={{ paddingTop: 0 }}><div className="note warn cc-note"><Icon name="warning" /><span>Messages are waiting: {link.lastError}. We keep trying for two days.</span></div></div>}
      {link && (
        <div className="cc-f" style={{ paddingTop: 0 }}>
          {ask ? (
            <>
              <span className="xs grow"><b>{ask === "key" ? "Make a new key? The old one stops working at once." : "Disconnect? Your app stops getting messages and can't reply."}</b></span>
              <button type="button" className="btn btn-danger solid btn-sm" onClick={() => void (ask === "key" ? go("key", "POST", { action: "key" }, "New key made") : go("off", "DELETE", null, "Disconnected"))} data-testid="apps-confirm">{ask === "key" ? "Make a new key" : "Disconnect"}</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAsk("")}>Cancel</button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-soft btn-sm" disabled={!!busy} onClick={() => void go("test", "POST", { action: "test" }, "The test arrived. Your app is connected")} data-testid="apps-test"><Icon name="paper-plane-tilt" />{busy === "test" ? "Sending…" : "Send a test"}</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAsk("key")}>New key <span className="mono faint">…{link.keyHint}</span></button>
              <span className="sp" />
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAsk("off")} data-testid="apps-off">Disconnect</button>
            </>
          )}
        </div>
      )}
      <details className="cc-unl" style={{ display: "block" }}>
        <summary className="xs" style={{ cursor: "pointer", fontWeight: 700 }}>For developers</summary>
        <div className="xs" style={{ padding: "8px 0", lineHeight: 1.6 }}>
          <p>Each message arrives as a POST like this:</p>
          <pre className="mono" style={{ overflowX: "auto", padding: 10, borderRadius: 8, background: "var(--sunken)", margin: "6px 0" }}>{EXAMPLE}</pre>
          <p>Check <code className="mono">X-NextBiz-Signature: t=…,v1=…</code>. <code className="mono">v1</code> is the HMAC-SHA256 of <code className="mono">t.body</code> with your key. Answer 200 within 8 seconds.</p>
          <p>To reply: <code className="mono">POST /api/v1/messages</code> with <code className="mono">Authorization: Bearer your key</code> and <code className="mono">{`{"channel":"instagram","to":"contact id","text":"Hi"}`}</code>. Customers can be answered for 24 hours after their last message.</p>
        </div>
      </details>
    </section>
  );
}
