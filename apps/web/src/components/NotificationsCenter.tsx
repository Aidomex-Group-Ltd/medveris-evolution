import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Badge, Button, EmptyState, Notice } from "@medveris/ui";
import { api } from "../lib/api";
import { useQuery } from "../lib/useQuery";
import { useFocusTrap } from "../lib/focusTrap";

export interface NotificationRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  resourceType: string | null;
  resourceId: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface NotificationSummary {
  unread: number;
  total: number;
  byKind: Array<{ kind: string; unread: number; total: number }>;
}

interface NotificationPage {
  notifications: NotificationRow[];
  hasMore: boolean;
}

const PAGE_SIZE = 25;
/** How often the badge refreshes its server-side unread count. */
export const NOTIFICATION_POLL_MS = 60_000;

export const NOTIFICATION_KIND_LABELS: Record<string, string> = {
  "patient-registered": "Patient registrations",
  "medication-dispensed": "Medicines dispensed",
  "department-escalation": "Department escalations",
  "critical-result": "Critical results",
  "clarification": "Clarifications",
  "low-stock": "Low stock",
  "near-expiry": "Near expiry",
};

export function notificationKindLabel(kind: string): string {
  return NOTIFICATION_KIND_LABELS[kind] ?? kind.replace(/-/g, " ");
}

/** The record a notification points at, when the app has a page for it. */
export function notificationTarget(row: Pick<NotificationRow, "resourceType" | "resourceId">): { to: string; label: string } | null {
  if (!row.resourceId) return null;
  switch (row.resourceType) {
    case "Patient":
      return { to: `/patients/${encodeURIComponent(row.resourceId)}/workspace`, label: "Open patient" };
    case "Dispense":
      return { to: "/pharmacy", label: "Open pharmacy" };
    default:
      return null;
  }
}

/** Badge text for an unread count: exact up to 99, then "99+". */
export function unreadBadgeText(unread: number): string | null {
  if (!Number.isFinite(unread) || unread <= 0) return null;
  return unread > 99 ? "99+" : String(Math.trunc(unread));
}

/** Server-side unread counters, refreshed on an interval and after every action. */
export function useNotificationSummary() {
  const summary = useQuery<NotificationSummary>("/notifications/summary", { enabled: true });
  const { reload } = summary;
  useEffect(() => {
    const timer = window.setInterval(reload, NOTIFICATION_POLL_MS);
    const onChange = () => reload();
    window.addEventListener("medveris:notifications-changed", onChange);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("medveris:notifications-changed", onChange);
    };
  }, [reload]);
  return summary;
}

function announceChange() {
  window.dispatchEvent(new Event("medveris:notifications-changed"));
}

/**
 * The notifications page: filters, counters and actions (mark read, mark all read, open the record).
 * Used both as the /notifications route and inside the full-screen notifications dialog.
 */
export function NotificationsCenter({ onNavigate }: { onNavigate?: () => void }) {
  const navigate = useNavigate();
  const summary = useNotificationSummary();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [kind, setKind] = useState<string | null>(null);
  const [rows, setRows] = useState<NotificationRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const query = useCallback((offset: number) => {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    if (unreadOnly) params.set("unread", "true");
    if (kind) params.set("kind", kind);
    return `/notifications?${params.toString()}`;
  }, [unreadOnly, kind]);

  const load = useCallback(async (offset: number) => {
    setLoading(true);
    setError(null);
    try {
      const page = await api<NotificationPage>(query(offset));
      setRows((current) => (offset === 0 ? page.notifications : [...current, ...page.notifications]));
      setHasMore(page.hasMore);
    } catch {
      setError("Notifications could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    void load(0);
  }, [load]);

  async function act(key: string, path: string) {
    setBusy(key);
    setError(null);
    try {
      await api(path, { method: "POST" });
      announceChange();
      summary.reload();
      await load(0);
    } catch {
      setError("The notification could not be updated. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function open(row: NotificationRow) {
    const target = notificationTarget(row);
    if (!target) return;
    if (!row.readAt) {
      try {
        await api(`/notifications/${row.id}/read`, { method: "POST" });
        announceChange();
      } catch {
        // Opening the record matters more than the read marker; the row stays unread.
      }
    }
    onNavigate?.();
    navigate(target.to);
  }

  const unread = summary.data?.unread ?? 0;
  const kindUnread = kind ? summary.data?.byKind.find((entry) => entry.kind === kind)?.unread ?? 0 : unread;
  const kinds = summary.data?.byKind ?? [];

  return (
    <div className="mv-notifications-center">
      <div className="mv-notifications-center__toolbar">
        <div className="mv-notifications-center__counts" aria-live="polite">
          <strong>{unread}</strong> unread of {summary.data?.total ?? 0}
        </div>
        <div className="mv-row" role="group" aria-label="Show">
          <Button size="sm" variant={unreadOnly ? "ghost" : "secondary"} aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>All</Button>
          <Button size="sm" variant={unreadOnly ? "secondary" : "ghost"} aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>Unread</Button>
        </div>
        <Button
          size="sm"
          variant="primary"
          busy={busy === "all"}
          disabled={!kindUnread}
          onClick={() => void act("all", kind ? `/notifications/read-all?kind=${encodeURIComponent(kind)}` : "/notifications/read-all")}
        >
          {kind ? `Mark all ${notificationKindLabel(kind).toLowerCase()} read` : "Mark all read"}
        </Button>
      </div>

      {kinds.length ? (
        <div className="mv-notifications-center__kinds" role="group" aria-label="Filter by type">
          <button type="button" className={`mv-chip${kind === null ? " is-active" : ""}`} aria-pressed={kind === null} onClick={() => setKind(null)}>
            All types {unread ? <span className="mv-chip__count">{unreadBadgeText(unread)}</span> : null}
          </button>
          {kinds.map((entry) => (
            <button
              type="button"
              key={entry.kind}
              className={`mv-chip${kind === entry.kind ? " is-active" : ""}`}
              aria-pressed={kind === entry.kind}
              onClick={() => setKind(entry.kind)}
            >
              {notificationKindLabel(entry.kind)} {entry.unread ? <span className="mv-chip__count">{unreadBadgeText(entry.unread)}</span> : null}
            </button>
          ))}
        </div>
      ) : null}

      {error ? <Notice tone="danger">{error}</Notice> : null}
      {loading && !rows.length ? <p className="mv-small mv-muted">Loading notifications…</p> : null}
      {!loading && !error && !rows.length ? (
        <EmptyState title={unreadOnly ? "No unread notifications" : "No notifications"} description="Registrations, dispensing and other facility activity you oversee will appear here." />
      ) : null}

      <ul className="mv-notifications-center__list">
        {rows.map((row) => {
          const target = notificationTarget(row);
          return (
            <li key={row.id} className={`mv-notification mv-notification--row${row.readAt ? " is-read" : ""}`}>
              <div className="mv-notification__main">
                <div className="mv-row">
                  {!row.readAt ? <Badge tone="info">New</Badge> : null}
                  <Badge tone="neutral">{notificationKindLabel(row.kind)}</Badge>
                </div>
                <strong>{row.title}</strong>
                <p className="mv-small">{row.body}</p>
                <span className="mv-small mv-muted">{new Date(row.createdAt).toLocaleString()}</span>
              </div>
              <div className="mv-notification__actions">
                {target ? <Button size="sm" variant="secondary" onClick={() => void open(row)}>{target.label}</Button> : null}
                {!row.readAt ? (
                  <Button size="sm" variant="ghost" busy={busy === row.id} onClick={() => void act(row.id, `/notifications/${row.id}/read`)}>Mark read</Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {hasMore ? (
        <Button variant="secondary" busy={loading} onClick={() => void load(rows.length)}>Load more</Button>
      ) : null}
    </div>
  );
}

/** Full-screen notifications pop-up with the same page and actions. Escape or Close dismisses it. */
export function NotificationsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, { active: open, onEscape: onClose });
  if (!open) return null;
  return (
    <div className="mv-fullscreen" role="presentation">
      <div className="mv-fullscreen__panel" ref={panelRef} role="dialog" aria-modal="true" aria-labelledby="mv-notifications-title">
        <header className="mv-fullscreen__head">
          <h2 id="mv-notifications-title">Notifications</h2>
          <div className="mv-row">
            <Link className="mv-link-button" to="/notifications" onClick={onClose}>Open as page</Link>
            <Button size="sm" variant="secondary" onClick={onClose}>Close</Button>
          </div>
        </header>
        <div className="mv-fullscreen__body">
          <NotificationsCenter onNavigate={onClose} />
        </div>
      </div>
    </div>
  );
}
