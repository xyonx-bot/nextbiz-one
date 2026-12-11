import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkAppUrl, isPublicIp, signApp } from "@/lib/apps";

describe("connected app address", () => {
  it("takes a normal https address", () => {
    expect(checkAppUrl(" https://hooks.zapier.com/hooks/catch/1/2/ ")).toEqual({ ok: true, url: "https://hooks.zapier.com/hooks/catch/1/2/" });
  });
  it.each(["", "crm.example.com", "http://crm.example.com", "https://localhost/x", "https://one-db/x", "https://127.0.0.1/x", "https://127.1/x", "https://2130706433/", "https://[::1]/x",
    "https://u:p@crm.example.com", "https://crm.example.com:8443/x", "https://crm.example.com./x", `https://crm.example.com/${"x".repeat(600)}`])("refuses %s", (u) => {
    expect(checkAppUrl(u).ok).toBe(false);
  });
  it("knows our own network from the internet", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.18.0.2", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "not an ip"]) expect(isPublicIp(ip), ip).toBe(false);
    for (const ip of ["1.1.1.1", "172.64.1.1", "104.16.0.1", "2606:4700::1111"]) expect(isPublicIp(ip), ip).toBe(true);
  });
});

it("signs the time and the body", () => {
  expect(signApp("nbo_k", '{"a":1}', 1700000000)).toBe(`t=1700000000,v1=${createHmac("sha256", "nbo_k").update('1700000000.{"a":1}').digest("hex")}`);
});
