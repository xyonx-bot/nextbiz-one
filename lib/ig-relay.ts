import type { IgSendResult } from "./instagram";

/**
 * Team replies for an account whose chats another Meta app controls. Instagram refuses our send there
 * ("not the thread owner"), so a reply typed by a person is handed to that app's sender instead (an n8n workflow).
 * Off unless all three IG_TEAM_RELAY_* settings are set, and only for that one account. Never used for automation.
 */
export function usesTeamRelay(igUserId: string): boolean {
  const { IG_TEAM_RELAY_ACCOUNT: account, IG_TEAM_RELAY_URL: url, IG_TEAM_RELAY_KEY: key } = process.env;
  return !!account && !!url && !!key && igUserId === account;
}

export async function relayTeamDm(igsid: string, text: string): Promise<IgSendResult> {
  // no retry and no direct send afterwards: after a timeout the message may already be out
  const unsure: IgSendResult = { ok: false, error: "No clear answer from Instagram. Check the chat before sending again." };
  try {
    const r = await fetch(process.env.IG_TEAM_RELAY_URL!, {
      method: "POST", signal: AbortSignal.timeout(25_000),
      headers: { "Content-Type": "application/json", "x-nbx-key": process.env.IG_TEAM_RELAY_KEY! },
      body: JSON.stringify({ to: igsid, text }),
    });
    if (r.status === 404) return { ok: false, error: "The sender for this Instagram account is switched off." };
    const j = (await r.json()) as { ok?: boolean; mid?: string; error?: string; code?: number };
    if (j.ok && j.mid) return { ok: true, mid: j.mid };
    return j.error ? { ok: false, error: j.error, code: j.code } : unsure;
  } catch { return unsure; }
}
