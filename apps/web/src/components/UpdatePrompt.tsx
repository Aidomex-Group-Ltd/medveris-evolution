import { useEffect, useState } from "react";
import { Button } from "@medveris/ui";
import { checkForUpdate, UPDATE_CHECK_INTERVAL_MS, useUpdateState } from "../lib/app-version";

/**
 * "A new version of Medveris is available": shown on every screen once a newer release is live (or
 * this tab's build files are gone). Update now reloads into the new release; Later hides the prompt
 * until a further release appears. The tab checks every few minutes and whenever it regains focus or
 * its connection, in addition to the version every API response reports.
 */
export function UpdatePrompt({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const update = useUpdateState();
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  useEffect(() => {
    const check = () => { if (document.visibilityState === "visible") void checkForUpdate(); };
    const timer = window.setInterval(check, UPDATE_CHECK_INTERVAL_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
    };
  }, []);

  if (!update.available || dismissedKey === update.key) return null;
  const staleFiles = update.reason === "stale-files";
  return (
    <div className="mv-update-prompt" role="alert" aria-live="assertive">
      <div>
        <strong>A new version of Medveris is available.</strong>{" "}
        <span>
          {staleFiles
            ? "This page could not load because Medveris was updated. Update to continue."
            : "Update to get the latest features and fixes. Save any work in progress first."}
        </span>
      </div>
      <div className="mv-update-prompt__actions">
        <Button size="sm" onClick={reload}>Update now</Button>
        {staleFiles ? null : <Button size="sm" variant="ghost" onClick={() => setDismissedKey(update.key)}>Later</Button>}
      </div>
    </div>
  );
}
