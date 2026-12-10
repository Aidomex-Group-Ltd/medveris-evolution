import { describe, expect, it } from "vitest";
import {
  canQueueOffline, classifyOfflineResponse, nextOfflineRetryDelay, OFFLINE_MAX_ATTEMPTS, offlineOpRequest, offlineServerId,
  planOfflineUpload, resolveOfflineRefs, validateOfflineEnvelope, type OfflineOp,
} from "@medveris/domain";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const DEVICE = `dev_${uuid(99)}`;
const op = (n: number, type: string, payload: Record<string, unknown>, extra: Partial<OfflineOp> = {}): OfflineOp => ({
  opId: uuid(n), type, payload, status: "pending", attempts: 0, clientCreatedAt: `2026-12-05T10:0${n}:00Z`, deviceId: DEVICE, ...extra,
});

describe("offline operations (HMS sync rules)", () => {
  it("lets only the right roles queue each operation", () => {
    expect(canQueueOffline("patient.register", ["receptionist"])).toBe(true);
    expect(canQueueOffline("patient.register", ["nurse"])).toBe(true);
    expect(canQueueOffline("patient.register", ["pharmacist"])).toBe(false);
    expect(canQueueOffline("triage.record", ["nurse"])).toBe(true);
    expect(canQueueOffline("triage.record", ["receptionist"])).toBe(false);
    expect(canQueueOffline("prescription.create", ["clinician"])).toBe(true);
    expect(canQueueOffline("payment.cash", ["finance"])).toBe(true);
    expect(canQueueOffline("payment.cash", ["clinician"])).toBe(false);
    expect(canQueueOffline("admin.anything", ["facility_admin"])).toBe(false);
  });

  it("validates the envelope", () => {
    const good = op(1, "triage.record", { encounterId: uuid(5) }, { localId: "local_t1abcdef" });
    expect(validateOfflineEnvelope(good)).toBeNull();
    expect(validateOfflineEnvelope({ ...good, opId: "x" })).toMatch(/UUID/);
    expect(validateOfflineEnvelope({ ...good, type: "user.delete" })).toMatch(/Unknown/);
    expect(validateOfflineEnvelope({ ...good, localId: "abc" })).toMatch(/local_/);
    expect(validateOfflineEnvelope({ ...good, deviceId: "dev_1" })).toMatch(/deviceId/);
    expect(validateOfflineEnvelope({ ...good, clientCreatedAt: new Date(Date.now() + 3_600_000).toISOString() })).toMatch(/future/);
  });

  it("plans parents first, holds children for the server id, and blocks orphans", () => {
    const reg = op(1, "patient.register", { givenName: "A" }, { localId: "local_p1abcdef" });
    const visit = op(2, "encounter.walkin", { patientId: "local_p1abcdef", reason: "Fever" }, { localId: "local_e1abcdef" });
    const pay = op(3, "payment.cash", { invoiceId: uuid(7), amount: 1000 });
    const orphan = op(4, "triage.record", { encounterId: "local_goneabcd" });
    const plan = planOfflineUpload([pay, visit, reg, orphan]);
    expect(plan.ready.map((o) => o.type)).toEqual(["patient.register", "payment.cash"]);
    expect(plan.waiting.map((o) => o.type)).toEqual(["encounter.walkin"]);
    expect(plan.blocked.map((o) => o.type)).toEqual(["triage.record"]);

    const after = planOfflineUpload([{ ...reg, status: "synced" }, visit], { local_p1abcdef: uuid(9) });
    expect(after.ready.map((o) => o.type)).toEqual(["encounter.walkin"]);
    expect(resolveOfflineRefs(visit, { local_p1abcdef: uuid(9) }).payload.patientId).toBe(uuid(9));
    expect(planOfflineUpload([{ ...reg, status: "conflict" }, visit]).blocked.map((o) => o.type)).toEqual(["encounter.walkin"]);
    const exhausted = planOfflineUpload([{ ...reg, status: "failed", attempts: OFFLINE_MAX_ATTEMPTS }, visit]);
    expect(exhausted.ready).toHaveLength(0);
    expect(exhausted.blocked.map((o) => o.type)).toEqual(["encounter.walkin"]);
  });

  it("backs off and caps retries", () => {
    expect(nextOfflineRetryDelay(1, () => 0)).toBe(2_500);
    expect(nextOfflineRetryDelay(3, () => 0)).toBe(10_000);
    expect(nextOfflineRetryDelay(30, () => 0.999999)).toBeLessThanOrEqual(15 * 60_000);
  });

  it("classifies server answers", () => {
    expect(classifyOfflineResponse(201)).toBe("applied");
    expect(classifyOfflineResponse(409)).toBe("conflict");
    expect(classifyOfflineResponse(0)).toBe("retry");
    expect(classifyOfflineResponse(503)).toBe("retry");
    expect(classifyOfflineResponse(423)).toBe("retry");
    expect(classifyOfflineResponse(403)).toBe("rejected");
    expect(classifyOfflineResponse(422)).toBe("rejected");
  });

  it("replays through the normal endpoint and never lets a payload choose the path", () => {
    expect(offlineOpRequest("triage.record", { encounterId: uuid(5), complaint: "Fever" })).toEqual({ method: "POST", path: `/encounters/${uuid(5)}/triage`, body: { complaint: "Fever" } });
    expect(offlineOpRequest("payment.cash", { invoiceId: uuid(7), amount: 500, method: "mobile-money" }).body).toMatchObject({ invoiceId: uuid(7), method: "cash" });
    expect(() => offlineOpRequest("triage.record", { encounterId: "../../admin/users" })).toThrow(/synchronised record/);
    expect(() => offlineOpRequest("payment.cash", { invoiceId: "local_x1abcdef" })).toThrow();
    expect(offlineServerId("patient.register", { patient: { patientId: uuid(3) } })).toBe(uuid(3));
    expect(offlineServerId("encounter.walkin", { encounterId: "not-a-uuid" })).toBeNull();
  });
});
