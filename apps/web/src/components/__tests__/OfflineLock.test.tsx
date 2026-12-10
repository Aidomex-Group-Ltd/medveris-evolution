import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ACTIVITY_KEY, LOCK_KEY, OfflineLock } from "../OfflineLock";
import * as queue from "../../lib/offline-queue";

const logout = vi.fn(async () => undefined);
vi.mock("../../lib/auth", () => ({ useAuth: () => ({ logout }) }));
vi.mock("../../lib/offline-queue", () => ({
  provisioned: vi.fn(async () => ({ generatedAt: "", offlineUntil: "", policy: { inactivityLockMinutes: 15 } })),
  hasOfflinePin: vi.fn(async () => true),
  onOfflineChange: () => () => undefined,
  verifyOfflinePin: vi.fn(),
  OFFLINE_PIN_MAX_FAILURES: 5,
}));

const verify = vi.mocked(queue.verifyOfflinePin);

describe("OfflineLock", () => {
  beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });
  afterEach(() => localStorage.clear());

  it("locks a prepared device idle past the facility limit, and a reload stays locked", async () => {
    localStorage.setItem(ACTIVITY_KEY, String(Date.now() - 16 * 60_000));
    const first = render(<OfflineLock />);
    expect(await screen.findByRole("dialog", { name: "Locked after inactivity" })).toBeTruthy();
    expect(localStorage.getItem(LOCK_KEY)).toBe("1");
    first.unmount();
    render(<OfflineLock />);
    expect(screen.getByRole("dialog", { name: "Locked after inactivity" })).toBeTruthy();
  });

  it("does not lock while the user is active", async () => {
    localStorage.setItem(ACTIVITY_KEY, String(Date.now()));
    render(<OfflineLock />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("unlocks with the right PIN and signs out once the data is wiped", async () => {
    localStorage.setItem(LOCK_KEY, "1");
    verify.mockResolvedValueOnce("wrong").mockResolvedValueOnce("ok");
    const view = render(<OfflineLock />);
    const pin = screen.getByLabelText("Offline PIN");
    fireEvent.change(pin, { target: { value: "1111" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(verify).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Wrong PIN/)).toBeTruthy();
    fireEvent.change(pin, { target: { value: "2468" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
    view.unmount();

    localStorage.setItem(LOCK_KEY, "1");
    verify.mockResolvedValueOnce("wiped");
    render(<OfflineLock />);
    fireEvent.change(screen.getByLabelText("Offline PIN"), { target: { value: "9999" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(logout).toHaveBeenCalled());
  });
});
