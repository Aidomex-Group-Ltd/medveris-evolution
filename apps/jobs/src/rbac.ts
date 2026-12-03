import type { Sql, Tx } from "@medveris/db";
import { withContext } from "@medveris/db";
import { errorFields, logEvent, metric } from "@medveris/platform";

export interface RbacExpiryResult {
  responsibilities: number;
  permissionGrants: number;
  error: string | null;
}

const RBAC_EXPIRY_INTERVAL_MS = 5 * 60_000;
let lastRbacExpiryRun = 0;

export async function maybeExpireRbacShadowGrants(
  sql: Sql,
  now = Date.now(),
): Promise<RbacExpiryResult> {
  if (now - lastRbacExpiryRun < RBAC_EXPIRY_INTERVAL_MS) {
    return { responsibilities: 0, permissionGrants: 0, error: null };
  }
  lastRbacExpiryRun = now;
  try {
    const result = await withContext(sql, { actorKind: "system" }, async (tx: Tx) => {
      const [counts] = await tx`select * from app.expire_rbac_shadow_records()`;
      return {
        responsibilities: Number(counts?.responsibilities ?? 0),
        permissionGrants: Number(counts?.permissionGrants ?? 0),
      };
    });
    const expired = result.responsibilities + result.permissionGrants;
    if (expired) metric("jobs.rbac_expiry", expired, result);
    return { ...result, error: null };
  } catch (error) {
    logEvent("error", "rbac_expiry_failed", errorFields(error, false));
    return { responsibilities: 0, permissionGrants: 0, error: (error as Error).message };
  }
}
