import { useSyncExternalStore } from "react";

/**
 * New-release detection. Every API response carries the serving Worker version
 * (`x-medveris-version`, set by withVersionHeader); the web shell and its assets are deployed with
 * that same version. The first version this tab sees is the one it was loaded from. When a later
 * response reports a different one, a new release is live and this tab is still running the old
 * code until it reloads, so the app offers an "Update now" button rather than reloading on its own
 * (a reload would discard unsaved form input).
 */
export const VERSION_HEADER = "x-medveris-version";

/** How often an idle tab asks whether a new release is live. */
export const UPDATE_CHECK_INTERVAL_MS = 5 * 60_000;

type Listener = () => void;

let loadedVersion: string | null = null;
let latestVersion: string | null = null;
let chunkFailure = false;
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Records the version a server response came from. Safe to call with a missing header. */
export function observeServerVersion(version: string | null | undefined): void {
  const value = version?.trim();
  if (!value) return;
  if (!loadedVersion) {
    loadedVersion = value;
    return;
  }
  if (value === latestVersion) return;
  latestVersion = value;
  emit();
}

/**
 * A lazily loaded page failed to download. After a release, an old tab asks for build files that the
 * new release no longer serves; reloading is the fix, so the update prompt is shown.
 */
export function reportChunkLoadFailure(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  const isChunkFailure = /dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk [\w-]+ failed|error loading dynamically imported/i.test(message);
  if (isChunkFailure && !chunkFailure) {
    chunkFailure = true;
    emit();
  }
  return isChunkFailure;
}

export interface UpdateState {
  available: boolean;
  /** Why the prompt is shown: a newer release is live, or this tab's build files are gone. */
  reason: "new-version" | "stale-files" | null;
  /** Identifies this particular prompt, so dismissing one release does not hide the next. */
  key: string | null;
}

const NONE: UpdateState = { available: false, reason: null, key: null };
const STALE_FILES: UpdateState = { available: true, reason: "stale-files", key: "stale-files" };
let newVersionState: UpdateState = NONE;

export function updateState(): UpdateState {
  if (chunkFailure) return STALE_FILES;
  if (!loadedVersion || !latestVersion || latestVersion === loadedVersion) return NONE;
  // useSyncExternalStore needs the same object until something changes.
  if (newVersionState.key !== latestVersion) newVersionState = { available: true, reason: "new-version", key: latestVersion };
  return newVersionState;
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUpdateState(): UpdateState {
  return useSyncExternalStore(subscribe, updateState, () => NONE);
}

/** Asks the server which version is live. Network failures are ignored (offline work continues). */
export async function checkForUpdate(fetcher: typeof fetch = fetch): Promise<void> {
  try {
    const response = await fetcher("/api/v1/health/live", { cache: "no-store", credentials: "same-origin" });
    observeServerVersion(response.headers.get(VERSION_HEADER));
  } catch {
    /* offline or unreachable: try again on the next check */
  }
}

/** Test seam: forget everything this tab has observed. */
export function resetAppVersionForTests(): void {
  loadedVersion = null;
  latestVersion = null;
  chunkFailure = false;
  newVersionState = NONE;
  emit();
}
