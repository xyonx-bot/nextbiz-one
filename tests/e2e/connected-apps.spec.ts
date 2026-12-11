import { createHash, createHmac, randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";

/** Connected apps: new messages are queued for the business's own app, and the app can reply, only for its own business and only inside 24 hours. */
const DB = process.env.DATABASE_URL ?? "";
if (DB.includes("one-db:5432") || DB.includes("one.nextbizstudio.com")) { console.error("[PROD GUARD] aborted."); process.exit(0); }
const pool = new Pool({ connectionString: DB });
const SECRET = process.env.IG_APP_SECRET ?? "nbo-e2e-ig-secret";
const T = Date.now(), ACCT = `97${T}`, FAN = `appfan_${T}`;
const newKey = () => `nbo_${randomBytes(32).toString("hex")}`;
const KEY = newKey(), OTHER = newKey();
let wsId = "", otherWs = "";

const link = (ws: string, key: string) => pool.query(
  `INSERT INTO app_links (workspace_id, url, key_hash, key_hint) VALUES ($1, 'https://crm.example.com/hook', $2, 'test') ON CONFLICT (workspace_id) DO UPDATE SET key_hash = EXCLUDED.key_hash`,
  [ws, createHash("sha256").update(key).digest("hex")]);
const dm = (page: Page, mid: string, text: string) => {
  const b = JSON.stringify({ object: "instagram", entry: [{ id: ACCT, time: Date.now(), messaging: [{ sender: { id: FAN, username: FAN }, recipient: { id: ACCT }, timestamp: String(Date.now()), message: { mid, text } }] }] });
  return page.request.post("/api/webhooks/instagram", { data: b, headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + createHmac("sha256", SECRET).update(b).digest("hex") } });
};
const send = (page: Page, key: string, data: object) => page.request.post("/api/v1/messages", { data, headers: { authorization: `Bearer ${key}` } });
const events = async () => (await pool.query(`SELECT e.channel, m.body, m.direction FROM app_events e JOIN ig_messages m ON m.id = e.message_id JOIN ig_threads t ON t.id = m.thread_id WHERE e.workspace_id = $1 AND t.igsid = $2 ORDER BY e.id`, [wsId, FAN])).rows;

test.describe.serial("connected apps", () => {
  test.beforeAll(async () => {
    wsId = (await pool.query(`SELECT workspace_id FROM users WHERE lower(email) = lower($1)`, [process.env.OPERATOR_EMAIL ?? "operator@nextbiz.one"])).rows[0]?.workspace_id
      ?? (await pool.query(`SELECT id FROM workspaces WHERE name = 'NextBiz One'`)).rows[0].id;
    otherWs = (await pool.query(`INSERT INTO workspaces (name) VALUES ($1) RETURNING id`, [`apps-e2e-${T}`])).rows[0].id;
    await pool.query(`INSERT INTO ig_accounts (workspace_id, ig_user_id, username, live) VALUES ($1, $2, $3, true)`, [wsId, ACCT, `apps_${T}`]);
  });
  test.afterAll(async () => {
    await pool.query(`DELETE FROM app_links WHERE workspace_id = ANY($1::uuid[])`, [[wsId, otherWs]]);
    await pool.query(`DELETE FROM app_events WHERE workspace_id = $1`, [wsId]);
    await pool.query(`DELETE FROM ig_accounts WHERE ig_user_id = $1`, [ACCT]);
    await pool.query(`DELETE FROM workspaces WHERE id = $1`, [otherWs]);
    await pool.end();
  });

  test("nothing is queued until an app is connected, then every message is", async ({ page }) => {
    expect((await dm(page, `a1-${T}`, "before")).status()).toBe(200);
    await expect.poll(async () => (await pool.query(`SELECT 1 FROM ig_messages WHERE mid = $1`, [`a1-${T}`])).rowCount).toBe(1);
    expect(await events()).toEqual([]);
    await link(wsId, KEY); await link(otherWs, OTHER);
    expect((await dm(page, `a2-${T}`, "price?")).status()).toBe(200);
    await expect.poll(events).toEqual([{ channel: "instagram", body: "price?", direction: "in" }]);
  });

  test("the app can reply with its own key only", async ({ page }) => {
    expect((await page.request.get("/api/v1/me", { headers: { authorization: `Bearer ${newKey()}` } })).status()).toBe(401);
    expect((await page.request.get("/api/v1/me", { headers: { authorization: `Bearer ${KEY}` } })).status()).toBe(200);
    expect((await send(page, "", { channel: "instagram", to: FAN, text: "x" })).status()).toBe(401);
    expect((await send(page, OTHER, { channel: "instagram", to: FAN, text: "x" })).status()).toBe(404);
    const bot = await send(page, KEY, { channel: "instagram", to: FAN, text: "your number?", as: "automation" });
    expect(bot.status()).toBe(200);
    const paused = async () => (await pool.query(`SELECT automation_paused FROM ig_threads WHERE igsid = $1`, [FAN])).rows[0].automation_paused;
    expect(await paused()).toBe(false);
    expect((await (await send(page, KEY, { channel: "instagram", to: FAN, text: "Namaste" })).json()).id).toBeTruthy();
    expect(await paused()).toBe(true);
    expect((await events()).map((e) => e.body)).toEqual(["price?", "your number?", "Namaste"]);
  });

  test("no reply after 24 hours", async ({ page }) => {
    await pool.query(`UPDATE ig_threads SET last_inbound_at = now() - interval '25 hours' WHERE igsid = $1`, [FAN]);
    const r = await send(page, KEY, { channel: "instagram", to: FAN, text: "late" });
    expect(r.status()).toBe(403);
    expect((await r.json()).code).toBe("window_closed");
  });

  test("the Connections page shows it, and a private address is refused", async ({ page }) => {
    expect((await page.request.get("/api/apps")).status()).toBe(401);
    await page.goto("/login");
    await page.fill("#email", process.env.OPERATOR_EMAIL ?? "operator@nextbiz.one");
    await page.fill("#password", process.env.OPERATOR_PASS ?? "operator-test-pass");
    await Promise.all([page.click("button[type=submit]"), page.waitForURL("**/")]);
    await page.goto("/connections");
    await expect(page.getByTestId("apps-url")).toHaveValue("https://crm.example.com/hook");
    await page.getByTestId("apps-url").fill("https://127.0.0.1/x");
    await page.getByTestId("apps-save").click();
    await expect(page.getByTestId("cc-apps")).toContainText("normal public web address");
    await page.getByTestId("apps-off").click();
    await page.getByTestId("apps-confirm").click();
    await expect(page.getByTestId("cc-apps")).toContainText("Disconnected");
    expect((await page.request.get("/api/v1/me", { headers: { authorization: `Bearer ${KEY}` } })).status()).toBe(401);
  });
});
