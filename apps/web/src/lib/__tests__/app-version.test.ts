import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkForUpdate, observeServerVersion, reportChunkLoadFailure, resetAppVersionForTests, updateState } from "../app-version";

describe("new-release detection", () => {
  beforeEach(() => resetAppVersionForTests());

  it("treats the first version seen as the one this tab was loaded from", () => {
    observeServerVersion("v1");
    observeServerVersion("v1");
    expect(updateState().available).toBe(false);
  });

  it("offers an update once the server reports a different release", () => {
    observeServerVersion("v1");
    observeServerVersion("v2");
    expect(updateState()).toMatchObject({ available: true, reason: "new-version", key: "v2" });
    // Same object until something changes (required by useSyncExternalStore).
    expect(updateState()).toBe(updateState());
    observeServerVersion("v3");
    expect(updateState().key).toBe("v3");
  });

  it("stops offering it when the server is back on the loaded release (a rollback)", () => {
    observeServerVersion("v1");
    observeServerVersion("v2");
    observeServerVersion("v1");
    expect(updateState().available).toBe(false);
  });

  it("ignores responses without a version header", () => {
    observeServerVersion(null);
    observeServerVersion(undefined);
    observeServerVersion("  ");
    observeServerVersion("v1");
    observeServerVersion(null);
    expect(updateState().available).toBe(false);
  });

  it("asks the server and reads the version header", async () => {
    const fetcher = vi.fn(async () => new Response("{}", { headers: { "x-medveris-version": "v1" } }))
      .mockImplementationOnce(async () => new Response("{}", { headers: { "x-medveris-version": "v1" } }))
      .mockImplementationOnce(async () => new Response("{}", { headers: { "x-medveris-version": "v2" } }));
    await checkForUpdate(fetcher as unknown as typeof fetch);
    await checkForUpdate(fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith("/api/v1/health/live", expect.objectContaining({ cache: "no-store" }));
    expect(updateState().key).toBe("v2");
  });

  it("keeps working offline: a failed check changes nothing", async () => {
    observeServerVersion("v1");
    await checkForUpdate((async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch);
    expect(updateState().available).toBe(false);
  });

  it("recognises a page whose build files are gone after a release", () => {
    expect(reportChunkLoadFailure(new TypeError("Failed to fetch dynamically imported module: https://medveris.online/assets/RadiologyPage-x.js"))).toBe(true);
    expect(updateState()).toMatchObject({ available: true, reason: "stale-files" });
  });

  it("does not treat ordinary page errors as a stale release", () => {
    expect(reportChunkLoadFailure(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(updateState().available).toBe(false);
  });
});
