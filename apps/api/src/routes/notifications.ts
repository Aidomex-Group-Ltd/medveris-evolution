import { Hono } from "hono";
import { uuidSchema } from "@medveris/contracts";
import { requireAuth, withActor } from "../auth/middleware.js";
import { writeAudit } from "../lib/audit.js";
import { requestAudit } from "../lib/actor.js";
import { NotFoundError, ValidationError } from "../lib/errors.js";
import type { AppEnv } from "../types.js";

export const notificationRoutes = new Hono<AppEnv>();

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

/**
 * The caller's notification inbox. Row-level security restricts every query to
 * `recipient_user_id = app.current_user()`, so no tenant or role check is needed here.
 */
const KINDS = new Set([
  "low-stock", "near-expiry", "critical-result", "clarification", "department-escalation",
  "patient-registered", "medication-dispensed",
]);

notificationRoutes.get("/notifications", async (c) => {
  requireAuth(c);
  const unread = c.req.query("unread") === "true";
  const kind = c.req.query("kind");
  if (kind && !KINDS.has(kind)) throw new ValidationError("Unknown notification kind");
  const requested = Number(c.req.query("limit") ?? DEFAULT_LIMIT);
  const limit = Number.isFinite(requested) ? Math.min(MAX_LIMIT, Math.max(1, Math.trunc(requested))) : DEFAULT_LIMIT;
  const requestedOffset = Number(c.req.query("offset") ?? 0);
  const offset = Number.isFinite(requestedOffset) ? Math.min(10_000, Math.max(0, Math.trunc(requestedOffset))) : 0;
  const notifications = await withActor(c, async (tx) => tx`
    select id, kind, title, body, resource_type, resource_id, created_at, read_at
      from notifications
     where ${unread ? tx`read_at is null` : tx`true`}
       and ${kind ? tx`kind = ${kind}` : tx`true`}
     order by created_at desc, id desc
     limit ${limit + 1} offset ${offset}
  `);
  return c.json({ notifications: notifications.slice(0, limit), hasMore: notifications.length > limit, limit, offset });
});

/**
 * Counters for the inbox badge and the notifications page. Counted on the server so the badge is
 * not limited to however many rows a list happened to load.
 */
notificationRoutes.get("/notifications/summary", async (c) => {
  requireAuth(c);
  const [summary] = await withActor(c, async (tx) => tx`
    select count(*) filter (where read_at is null)::int as unread,
           count(*)::int as total
      from notifications
  `);
  const byKind = await withActor(c, async (tx) => tx`
    select kind, count(*) filter (where read_at is null)::int as unread, count(*)::int as total
      from notifications
     group by kind
     order by kind
  `);
  return c.json({ unread: Number(summary?.unread ?? 0), total: Number(summary?.total ?? 0), byKind });
});

notificationRoutes.post("/notifications/read-all", async (c) => {
  const auth = requireAuth(c);
  const kind = c.req.query("kind");
  if (kind && !KINDS.has(kind)) throw new ValidationError("Unknown notification kind");
  const updated = await withActor(c, async (tx) => {
    const rows = await tx`
      update notifications
         set read_at = now(), read_by = ${auth.user.id}
       where read_at is null
         and ${kind ? tx`kind = ${kind}` : tx`true`}
       returning id, tenant_id`;
    // The inbox spans every facility the user belongs to, but audit rows may only be written in the
    // active facility's context, so one record carries the per-facility counts.
    const byTenant: Record<string, number> = {};
    for (const row of rows) byTenant[String(row.tenantId)] = (byTenant[String(row.tenantId)] ?? 0) + 1;
    if (rows.length) {
      await writeAudit(tx, c.get("deps").config, {
        ...requestAudit(c, "notification.read-all", {
          resourceType: "Notification",
          resourceId: null,
          metadata: { count: rows.length, byTenant, ...(kind ? { kind } : {}) },
        }),
        tenantId: auth.activeTenant?.id ?? String(rows[0]!.tenantId),
      });
    }
    return rows.length;
  });
  return c.json({ ok: true, updated });
});

notificationRoutes.post("/notifications/:id/read", async (c) => {
  const auth = requireAuth(c);
  const id = uuidSchema.parse(c.req.param("id"));
  const notification = await withActor(c, async (tx) => {
    const rows = await tx`
      update notifications
         set read_at = coalesce(read_at, now()), read_by = coalesce(read_by, ${auth.user.id})
       where id = ${id}
       returning id, tenant_id, kind, title, read_at`;
    if (!rows[0]) throw new NotFoundError("Notification not found");
    // Audit in the active facility's context (the only one RLS accepts); the notification may belong
    // to another facility the user is a member of, which the metadata records.
    await writeAudit(tx, c.get("deps").config, {
      ...requestAudit(c, "notification.read", {
        resourceType: "Notification",
        resourceId: id,
        metadata: { notificationTenantId: String(rows[0].tenantId) },
      }),
      tenantId: auth.activeTenant?.id ?? String(rows[0].tenantId),
    });
    return rows[0];
  });
  return c.json({ notification });
});
