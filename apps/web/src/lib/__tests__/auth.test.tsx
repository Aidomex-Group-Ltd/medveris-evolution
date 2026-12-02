import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { ReactNode } from "react";

import { AuthProvider, useAuth } from "../auth";
import * as apiModule from "../api";
import { ApiError } from "../api";

vi.mock("../api", async () => {
  const actual = await vi.importActual<typeof import("../api")>("../api");
  return {
    ...actual,
    api: vi.fn(),
    clearCsrfToken: vi.fn(),
    hasCsrfToken: vi.fn(() => false),
    setCsrfToken: vi.fn(),
  };
});

const api = vi.mocked(apiModule.api);
const clearCsrfToken = vi.mocked(apiModule.clearCsrfToken);

function wrapper({ children }: { children: ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}

describe("useAuth.logout", () => {
  beforeEach(() => {
    api.mockReset();
    clearCsrfToken.mockReset();
    vi.mocked(apiModule.hasCsrfToken).mockReturnValue(false);
    api.mockResolvedValue({ authenticated: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("clears local auth state on successful logout", async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => { await Promise.resolve(); });

    api.mockResolvedValueOnce({ ok: true });
    await act(async () => { await result.current.logout(); });

    expect(api).toHaveBeenCalledWith("/auth/logout", { method: "POST" });
    expect(clearCsrfToken).toHaveBeenCalled();
    expect(result.current.me).toBeNull();
    expect(result.current.signedOut).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it("treats 401 as successful local sign-out", async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => { await Promise.resolve(); });

    api.mockRejectedValueOnce(new ApiError(401, "unauthenticated", "Please sign in and try again."));
    await act(async () => { await result.current.logout(); });

    expect(clearCsrfToken).toHaveBeenCalled();
    expect(result.current.me).toBeNull();
    expect(result.current.signedOut).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it("clears local auth state on network error", async () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    await act(async () => { await Promise.resolve(); });

    api.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => { await result.current.logout(); });

    expect(clearCsrfToken).toHaveBeenCalled();
    expect(result.current.me).toBeNull();
    expect(result.current.signedOut).toBe(true);
    expect(result.current.error).toBeNull();
  });
});
