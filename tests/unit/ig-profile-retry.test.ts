import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A tiny fake database: one account with a token, one chat that has no name yet.
type Thread = { id: string; username: string | null; name: string | null; profile_pic: string | null; profile_pic_at: string | null };
const db = vi.hoisted(() => ({ thread: null as Thread | null, sql: [] as string[] }));
vi.mock("@/lib/db", () => ({
  getPool: () => ({
    query: async (sql: string, args: unknown[]) => {
      db.sql.push(sql);
      if (sql.includes("FROM ig_accounts WHERE id")) return { rows: [{ access_token: "tok", ig_user_id: "biz", live: true }] };
      if (sql.startsWith("SELECT id, username, name, profile_pic_at FROM ig_threads")) return { rows: db.thread ? [db.thread] : [] };
      if (sql.startsWith("UPDATE ig_threads SET profile_pic")) {
        const t = db.thread!;
        const [, pic, name, username] = args as (string | null)[];
        Object.assign(t, { profile_pic: pic ?? t.profile_pic, profile_pic_at: new Date().toISOString(), name: t.name ?? name, username: t.username ?? username });
        return { rows: [] };
      }
      return { rows: [] };
    },
  }),
}));

const { ensureThread } = await import("@/lib/instagram");
const graph = vi.fn();

beforeEach(() => {
  vi.stubEnv("IG_LIVE", "true");
  vi.stubGlobal("fetch", graph);
  graph.mockReset();
  db.sql.length = 0;
  db.thread = { id: "t1", username: null, name: null, profile_pic: null, profile_pic_at: null };
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const answer = (body: object, ok = true) => graph.mockResolvedValueOnce(new Response(JSON.stringify(body), { status: ok ? 200 : 400 }));

describe("a chat that began without a name", () => {
  it("looks the person up again when they write", async () => {
    answer({ username: "meera_bakes", name: "Meera" });
    expect(await ensureThread("ws", "acct", "fan-1", null, true)).toEqual({ id: "t1", created: false });
    expect(graph).toHaveBeenCalledOnce();
    expect(db.thread).toMatchObject({ username: "meera_bakes", name: "Meera" });
  });

  it("does not look up for our own messages", async () => {
    await ensureThread("ws", "acct", "fan-1", null, false);
    expect(graph).not.toHaveBeenCalled();
  });

  it("asks Instagram at most once every 6 hours when it still finds nothing", async () => {
    answer({ error: { message: "no consent" } }, false);
    await ensureThread("ws", "acct", "fan-1", null, true);
    await ensureThread("ws", "acct", "fan-1", null, true);
    expect(graph).toHaveBeenCalledOnce();
    db.thread!.profile_pic_at = new Date(Date.now() - 7 * 3600000).toISOString();
    answer({ username: "late_name" });
    await ensureThread("ws", "acct", "fan-1", null, true);
    expect(db.thread!.username).toBe("late_name");
  });

  it("never asks when the name is already known, and a failed call never breaks the message", async () => {
    db.thread!.username = "known";
    await ensureThread("ws", "acct", "fan-1", null, true);
    expect(graph).not.toHaveBeenCalled();
    db.thread!.username = null;
    graph.mockRejectedValueOnce(new Error("network"));
    await expect(ensureThread("ws", "acct", "fan-1", null, true)).resolves.toEqual({ id: "t1", created: false });
  });
});
