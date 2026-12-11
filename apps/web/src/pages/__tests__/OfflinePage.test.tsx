import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { OfflinePage } from "../OfflinePage";
import * as apiModule from "../../lib/api";
import * as queue from "../../lib/offline-queue";

vi.mock("../../lib/api", () => ({
  api: vi.fn(),
  ApiError: class extends Error {},
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));
vi.mock("../../lib/auth", () => ({ useAuth: () => ({ me: { user: { displayName: "Rita Reception" }, activeTenant: { roles: ["receptionist"] } } }) }));
vi.mock("../../lib/offline-queue", () => ({
  clearSynced: vi.fn(), deviceId: vi.fn(async () => "dev_00000000-0000-4000-8000-000000000001"), discard: vi.fn(),
  enqueue: vi.fn(async () => ({})), expireIfStale: vi.fn(async () => false), isExhausted: () => false,
  hasOfflinePin: vi.fn(async () => false), OFFLINE_PIN: /^\d{4,8}$/,
  listQueued: vi.fn(async () => []), newLocalId: () => "local_00000000-0000-4000-8000-000000000009",
  onOfflineChange: () => () => undefined, prepareDevice: vi.fn(), provisioned: vi.fn(async () => undefined), syncNow: vi.fn(),
}));

const api = vi.mocked(apiModule.api);
const enqueue = vi.mocked(queue.enqueue);

describe("OfflinePage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.mockResolvedValue({ policy: { enabled: true, maxOfflineHours: 24, inactivityLockMinutes: 15, allowOfflinePayments: false, version: 1 } });
  });

  it("queues a walk-in as a registration plus a visit that points at the registration's local id", async () => {
    render(<MemoryRouter><OfflinePage /></MemoryRouter>);
    expect(await screen.findByText("Not prepared for offline work.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Given name"), { target: { value: "Queued" } });
    fireEvent.change(screen.getByLabelText("Family name"), { target: { value: "Walker" } });
    fireEvent.change(screen.getByLabelText("Date of birth"), { target: { value: "1994-04-04" } });
    fireEvent.change(screen.getByLabelText("Reason for visit"), { target: { value: "Fever" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue registration" }));
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(2));
    expect(enqueue.mock.calls[0]?.[0]).toBe("patient.register");
    expect(enqueue.mock.calls[0]?.[4]).toBe("local_00000000-0000-4000-8000-000000000009");
    expect(enqueue.mock.calls[1]?.[0]).toBe("encounter.walkin");
    expect(enqueue.mock.calls[1]?.[1]).toMatchObject({ patientId: "local_00000000-0000-4000-8000-000000000009", reason: "Fever" });
    // A receptionist does not see triage, the facility devices or the policy.
    expect(screen.queryByText("Offline policy")).toBeNull();
    expect(screen.queryByText("Triage offline")).toBeNull();
  });

  it("asks for a matching offline PIN before the device can be prepared", async () => {
    render(<MemoryRouter><OfflinePage /></MemoryRouter>);
    const prepare = await screen.findByRole("button", { name: "Prepare this device" }) as HTMLButtonElement;
    expect(prepare.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Offline PIN (4–8 digits)"), { target: { value: "2468" } });
    fireEvent.change(screen.getByLabelText("Confirm offline PIN"), { target: { value: "2469" } });
    expect(prepare.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Confirm offline PIN"), { target: { value: "2468" } });
    expect(prepare.disabled).toBe(false);
  });

  it("shows Offline when the connection drops between the first render and the listeners attaching", async () => {
    // First read (initial render) sees online; the drop happens before the effect subscribes, so no
    // "offline" event ever reaches the page. The badge must still end up on Offline.
    const onLine = vi.spyOn(window.navigator, "onLine", "get").mockReturnValueOnce(true).mockReturnValue(false);
    try {
      render(<MemoryRouter><OfflinePage /></MemoryRouter>);
      expect(await screen.findByText("Offline", { exact: true })).toBeTruthy();
      expect(screen.queryByText("Online", { exact: true })).toBeNull();
    } finally {
      onLine.mockRestore();
    }
  });
});
