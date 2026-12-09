import { afterAll, describe, expect, it } from "vitest";
import { createHarness } from "./support.js";

// The medical director is a senior clinician with governance review, and holds nothing financial.
const h = createHarness("medical-director");

afterAll(async () => {
  await h.sql.end({ timeout: 5 });
});

describe("medical director role", () => {
  it("works clinically and is refused billing", async () => {
    const md = await h.login("md@medveris.local");
    const me = await h.expectOk(await h.call(md, "/api/v1/me"));
    expect(me.activeTenant.roles).toEqual(expect.arrayContaining(["medical_director", "clinician"]));
    await h.expectOk(await h.call(md, "/api/v1/admissions?status=admitted"));
    await h.expectOk(await h.call(md, "/api/v1/wards"));
    expect((await h.call(md, "/api/v1/billing/overview")).status).toBe(403);
  });
});
