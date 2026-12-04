import { describe, expect, it } from "vitest";
import {
  assertDepartmentRequestTransition,
  canTransitionDepartmentRequest,
  departmentRequestIsOverdue,
  departmentRequestNeedsEscalation,
} from "@medveris/domain";

/**
 * Phase 2 exit criterion: "Due/overdue/escalation behavior is deterministic" and the
 * department-only transition rule. These are pure domain helpers, so they are covered here
 * without a browser or a database; the HTTP and queue behaviour is covered by
 * `tests/integration/department-requests-api.test.ts` and the cross-department journey.
 */

const NOW = new Date("2026-12-04T09:00:00.000Z");

describe("department request transitions", () => {
  it("allows only the transitions the department queue needs", () => {
    expect(canTransitionDepartmentRequest("requested", "accepted")).toBe(true);
    expect(canTransitionDepartmentRequest("requested", "in-progress")).toBe(true);
    expect(canTransitionDepartmentRequest("requested", "declined")).toBe(true);
    expect(canTransitionDepartmentRequest("accepted", "completed")).toBe(true);
    expect(canTransitionDepartmentRequest("in-progress", "completed")).toBe(true);
    expect(canTransitionDepartmentRequest("requested", "requested")).toBe(false);
    expect(canTransitionDepartmentRequest("accepted", "requested")).toBe(false);
  });

  it("keeps terminal requests immutable", () => {
    for (const from of ["completed", "declined", "cancelled"] as const) {
      for (const to of ["requested", "accepted", "in-progress", "completed", "declined", "cancelled"] as const) {
        expect(canTransitionDepartmentRequest(from, to), `${from} -> ${to}`).toBe(false);
      }
    }
  });

  it("lets the receiving department decide and the requester withdraw only", () => {
    expect(() => assertDepartmentRequestTransition("requested", "accepted", "department")).not.toThrow();
    expect(() => assertDepartmentRequestTransition("requested", "declined", "department")).not.toThrow();
    expect(() => assertDepartmentRequestTransition("requested", "accepted", "requester")).toThrow(
      /Only the receiving department can accept/,
    );
    expect(() => assertDepartmentRequestTransition("requested", "cancelled", "requester")).not.toThrow();
    expect(() => assertDepartmentRequestTransition("requested", "cancelled", "department")).toThrow(
      /Only the requesting side can cancel/,
    );
  });

  it("refuses to withdraw work that has already started", () => {
    expect(() => assertDepartmentRequestTransition("in-progress", "cancelled", "requester")).toThrow(
      /Work has started/,
    );
    expect(() => assertDepartmentRequestTransition("completed", "accepted", "department")).toThrow(
      /cannot become accepted/,
    );
  });
});

describe("department request overdue and escalation flags", () => {
  it("is overdue only for open requests past their due time", () => {
    expect(departmentRequestIsOverdue("requested", "2026-12-04T08:00:00.000Z", NOW)).toBe(true);
    expect(departmentRequestIsOverdue("accepted", new Date("2026-12-04T08:00:00.000Z"), NOW)).toBe(true);
    expect(departmentRequestIsOverdue("requested", "2026-12-04T10:00:00.000Z", NOW)).toBe(false);
    expect(departmentRequestIsOverdue("completed", "2026-12-04T08:00:00.000Z", NOW)).toBe(false);
    expect(departmentRequestIsOverdue("cancelled", "2026-12-04T08:00:00.000Z", NOW)).toBe(false);
  });

  it("treats a missing or invalid due date as never overdue", () => {
    expect(departmentRequestIsOverdue("requested", null, NOW)).toBe(false);
    expect(departmentRequestIsOverdue("requested", undefined, NOW)).toBe(false);
    expect(departmentRequestIsOverdue("requested", "not-a-date", NOW)).toBe(false);
  });

  it("needs escalation from an hour before the due time, and not for terminal requests", () => {
    expect(departmentRequestNeedsEscalation("requested", "2026-12-04T09:30:00.000Z", NOW)).toBe(true);
    expect(departmentRequestNeedsEscalation("requested", "2026-12-04T11:00:00.000Z", NOW)).toBe(false);
    expect(departmentRequestNeedsEscalation("requested", "2026-12-04T09:30:00.000Z", NOW, 2 * 60 * 60 * 1000)).toBe(
      true,
    );
    expect(departmentRequestNeedsEscalation("requested", "2026-12-04T11:00:00.000Z", NOW, 2 * 60 * 60 * 1000)).toBe(
      true,
    );
    expect(departmentRequestNeedsEscalation("declined", "2026-12-04T09:30:00.000Z", NOW)).toBe(false);
    expect(departmentRequestNeedsEscalation("completed", "2026-12-04T08:00:00.000Z", NOW)).toBe(false);
    expect(departmentRequestNeedsEscalation("requested", null, NOW)).toBe(false);
  });

  it("computes the same answer for queue, detail and sweep from one helper", () => {
    const dueAt = "2026-12-04T08:30:00.000Z";
    const first = departmentRequestIsOverdue("in-progress", dueAt, NOW);
    const second = departmentRequestIsOverdue("in-progress", dueAt, new Date(NOW.getTime()));
    expect(first).toBe(true);
    expect(second).toBe(first);
    expect(departmentRequestNeedsEscalation("in-progress", dueAt, NOW)).toBe(true);
  });
});
