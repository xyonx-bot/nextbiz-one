import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const row = { access_token: "tok", ig_user_id: "178", live: true };
vi.mock("@/lib/db", () => ({ getPool: () => ({ query: async () => ({ rows: [row] }) }) }));
import { igSendDm } from "@/lib/instagram";

const calls: { url: string; init: RequestInit }[] = [];
let answer: () => Response = () => new Response("{}");
beforeEach(() => {
  calls.length = 0; row.ig_user_id = "178";
  vi.stubEnv("IG_LIVE", "true"); vi.stubEnv("IG_TEAM_RELAY_ACCOUNT", "178");
  vi.stubEnv("IG_TEAM_RELAY_URL", "http://relay/hook"); vi.stubEnv("IG_TEAM_RELAY_KEY", "k");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => { calls.push({ url, init }); return answer(); });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("team replies through the app that controls the chat", () => {
  it("hands a person's reply to the relay", async () => {
    answer = () => Response.json({ ok: true, mid: "m1" });
    expect(await igSendDm("a", "55", "hi", true)).toEqual({ ok: true, mid: "m1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://relay/hook");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ to: "55", text: "hi" });
  });
  it("automation, other accounts and an unset relay go straight to Instagram", async () => {
    answer = () => Response.json({ message_id: "m2" });
    await igSendDm("a", "55", "hi");
    row.ig_user_id = "999"; await igSendDm("a", "55", "hi", true);
    row.ig_user_id = "178"; vi.stubEnv("IG_TEAM_RELAY_KEY", ""); await igSendDm("a", "55", "hi", true);
    expect(calls.map((c) => new URL(c.url).host)).toEqual(Array(3).fill("graph.instagram.com"));
  });
  it("passes Instagram's error on, and never sends twice when unsure", async () => {
    answer = () => Response.json({ ok: false, error: "400 nope (code 100)", code: 100 });
    expect(await igSendDm("a", "55", "hi", true)).toEqual({ ok: false, error: "400 nope (code 100)", code: 100 });
    calls.length = 0; answer = () => { throw new Error("timeout"); };
    expect((await igSendDm("a", "55", "hi", true)).ok).toBe(false);
    expect(calls).toHaveLength(1);
  });
});
