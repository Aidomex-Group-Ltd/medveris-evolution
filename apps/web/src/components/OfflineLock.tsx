import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Field, Input, Notice } from "@medveris/ui";
import { useAuth } from "../lib/auth";
import * as offline from "../lib/offline-queue";

/**
 * Inactivity lock for a device prepared for offline work (HMS offline policy "inactivityLockMinutes").
 * Only active while this browser holds a provisioned snapshot of today's patients. After the
 * facility's idle limit the screen is covered until the offline PIN is entered, which works without
 * a connection. The lock survives a reload; too many wrong PINs remove the snapshot and sign out.
 */
export const LOCK_KEY = "medveris-offline-locked";
export const ACTIVITY_KEY = "medveris-offline-last-activity";
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "touchstart", "wheel"] as const;

function readNumber(key: string): number {
  try { return Number(window.localStorage.getItem(key) ?? 0); } catch { return 0; }
}
function write(key: string, value: string | null) {
  try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}

export function OfflineLock() {
  const { logout } = useAuth();
  const [limitMs, setLimitMs] = useState<number | null>(null);
  const [locked, setLocked] = useState(() => readNumber(LOCK_KEY) === 1);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Whether this device is prepared, and the facility's idle limit from the snapshot.
  const refresh = useCallback(async () => {
    try {
      const [snapshot, pinSet] = await Promise.all([offline.provisioned(), offline.hasOfflinePin()]);
      const minutes = Number((snapshot?.policy as { inactivityLockMinutes?: number } | undefined)?.inactivityLockMinutes ?? 0);
      setLimitMs(snapshot && pinSet && minutes > 0 ? minutes * 60_000 : null);
      if (!snapshot || !pinSet) { write(LOCK_KEY, null); setLocked(false); }
    } catch {
      setLimitMs(null);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return offline.onOfflineChange(() => void refresh());
  }, [refresh]);

  // Track activity; lock once idle past the limit (also on return to a tab left idle).
  useEffect(() => {
    if (limitMs === null || locked) return undefined;
    if (!readNumber(ACTIVITY_KEY)) write(ACTIVITY_KEY, String(Date.now()));
    let last = 0;
    const touch = () => {
      const now = Date.now();
      if (now - last > 5_000) { last = now; write(ACTIVITY_KEY, String(now)); }
    };
    const check = () => {
      if (Date.now() - readNumber(ACTIVITY_KEY) >= limitMs) { write(LOCK_KEY, "1"); setLocked(true); }
    };
    check();
    for (const name of ACTIVITY_EVENTS) window.addEventListener(name, touch, { passive: true });
    document.addEventListener("visibilitychange", check);
    const timer = window.setInterval(check, 15_000);
    return () => {
      for (const name of ACTIVITY_EVENTS) window.removeEventListener(name, touch);
      document.removeEventListener("visibilitychange", check);
      window.clearInterval(timer);
    };
  }, [limitMs, locked]);

  useEffect(() => { if (locked) input.current?.focus(); }, [locked]);

  if (!locked) return null;

  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await offline.verifyOfflinePin(pin);
      setPin("");
      if (result === "ok") {
        write(ACTIVITY_KEY, String(Date.now()));
        write(LOCK_KEY, null);
        setLocked(false);
        return;
      }
      if (result === "wiped") {
        write(LOCK_KEY, null);
        setLocked(false);
        await logout();
        return;
      }
      setError(`Wrong PIN. After ${offline.OFFLINE_PIN_MAX_FAILURES} wrong attempts the offline data on this device is removed.`);
    } catch {
      setError("The PIN could not be checked on this device.");
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    write(LOCK_KEY, null);
    await logout();
  };

  return (
    <div className="mv-offline-lock" role="dialog" aria-modal="true" aria-labelledby="offline-lock-title">
      <form className="mv-offline-lock__panel mv-stack" onSubmit={unlock}>
        <h2 id="offline-lock-title">Locked after inactivity</h2>
        <p>This device holds today's patient information for offline work. Enter your offline PIN to continue.</p>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Field label="Offline PIN" htmlFor="offline-lock-pin">
          <Input ref={input} id="offline-lock-pin" type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 8))} required />
        </Field>
        <div className="mv-row">
          <Button type="submit" disabled={busy || pin.length < 4}>Unlock</Button>
          <Button type="button" variant="ghost" onClick={() => void signOut()} disabled={busy}>Sign out</Button>
        </div>
      </form>
    </div>
  );
}
