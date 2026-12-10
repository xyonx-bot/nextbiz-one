import { describe, expect, it } from "vitest";
import { crmAuthorized, crmConfig } from "@/lib/crm";

const env = { CRM_URL: "https://crm.example.test/", CRM_KEY: "k".repeat(40), CRM_IG_USERNAME: "@NextBizStudio" };

describe("CRM bridge", () => {
  it("is off unless everything is set", () => {
    expect(crmConfig({})).toBeNull();
    expect(crmConfig({ ...env, CRM_IG_USERNAME: "" })).toBeNull();
    expect(crmConfig({ ...env, CRM_KEY: "short" })).toBeNull();
    expect(crmConfig({ ...env, CRM_URL: "http://crm.example.test" })).toBeNull();
    expect(crmConfig(env)).toEqual({ url: "https://crm.example.test", key: "k".repeat(40), username: "nextbizstudio" });
  });
  it("only lets the right key in", () => {
    expect(crmAuthorized(`Bearer ${"k".repeat(40)}`, env)).toBe(true);
    expect(crmAuthorized(`Bearer ${"x".repeat(40)}`, env)).toBe(false);
    expect(crmAuthorized(null, env)).toBe(false);
    expect(crmAuthorized("Bearer ", {})).toBe(false);
  });
});
