/**
 * Medveris Command Centre authorization: a platform-operator plane that is independent of facility
 * RBAC and of commercial entitlements. Facility roles, facility administrator status, subscriptions
 * and trials never contribute to these permissions; only an approved, active operator membership
 * with assigned operator roles does. Deny by default: a permission not listed for a role is denied.
 *
 * The database holds the authoritative role-to-permission rows (migration 179); these constants seed
 * it, drive the UI, and are checked against it by tests.
 */

export const COMMAND_PERMISSIONS = [
  "observability.dashboard.read",
  "observability.logs.read",
  "observability.logs.live",
  "observability.metrics.read",
  "observability.traces.read",
  "workers.read",
  "workers.deploy",
  "workers.rollback",
  "infrastructure.read",
  "infrastructure.database.read",
  "infrastructure.database.manage",
  "security.events.read",
  "security.access.manage",
  "operators.read",
  "operators.invite",
  "operators.roles.assign",
  "operators.deactivate",
  "audit.logs.read",
  "platform.settings.manage",
] as const;

export type CommandPermission = (typeof COMMAND_PERMISSIONS)[number];

export const COMMAND_PERMISSION_LABELS: Record<CommandPermission, string> = {
  "observability.dashboard.read": "View the overview dashboard",
  "observability.logs.read": "Search historical Workers logs",
  "observability.logs.live": "Stream live Workers logs",
  "observability.metrics.read": "View Workers metrics",
  "observability.traces.read": "View distributed traces",
  "workers.read": "View Workers, versions and deployments",
  "workers.deploy": "Deploy Worker versions",
  "workers.rollback": "Roll back Worker deployments",
  "infrastructure.read": "View infrastructure health",
  "infrastructure.database.read": "View database health and migration state",
  "infrastructure.database.manage": "Manage database operations",
  "security.events.read": "View security events",
  "security.access.manage": "Revoke sessions and manage access",
  "operators.read": "View operators, requests and roles",
  "operators.invite": "Invite operators",
  "operators.roles.assign": "Approve operators and assign roles",
  "operators.deactivate": "Suspend and reactivate operators",
  "audit.logs.read": "Read Command Centre audit logs",
  "platform.settings.manage": "Manage platform configuration and custom roles",
};

/** Permissions that change infrastructure; none is exposed as a browser action in this release. */
export const COMMAND_MUTATING_INFRASTRUCTURE_PERMISSIONS: readonly CommandPermission[] = [
  "workers.deploy",
  "workers.rollback",
  "infrastructure.database.manage",
];

export const COMMAND_ENVIRONMENTS = ["production", "staging"] as const;
export type CommandEnvironment = (typeof COMMAND_ENVIRONMENTS)[number];

export interface CommandRoleDefinition {
  key: string;
  name: string;
  description: string;
  permissions: readonly CommandPermission[];
  /** Only a Platform Owner may assign, change or remove a protected role. */
  protected?: boolean;
}

const READ_TELEMETRY: CommandPermission[] = [
  "observability.dashboard.read",
  "observability.logs.read",
  "observability.logs.live",
  "observability.metrics.read",
  "observability.traces.read",
  "workers.read",
  "infrastructure.read",
];

export const COMMAND_BUILTIN_ROLES: readonly CommandRoleDefinition[] = [
  {
    key: "platform_owner",
    name: "Platform Owner",
    description: "Full authority over the Command Centre, including Platform Owner assignments.",
    permissions: COMMAND_PERMISSIONS,
    protected: true,
  },
  {
    key: "platform_administrator",
    name: "Platform Administrator",
    description: "Operates the platform and administers operators; cannot assign Platform Owner.",
    permissions: COMMAND_PERMISSIONS.filter((permission) => permission !== "infrastructure.database.manage"),
  },
  {
    key: "infrastructure_engineer",
    name: "Infrastructure Engineer",
    description: "Monitors and manages infrastructure, databases and Workers.",
    permissions: [...READ_TELEMETRY, "infrastructure.database.read", "infrastructure.database.manage", "workers.deploy", "workers.rollback"],
  },
  {
    key: "devops_engineer",
    name: "DevOps Engineer",
    description: "Releases and rolls back Workers and investigates telemetry.",
    permissions: [...READ_TELEMETRY, "infrastructure.database.read", "workers.deploy", "workers.rollback"],
  },
  {
    key: "security_officer",
    name: "Security Officer",
    description: "Investigates security events, revokes sessions and reviews audit trails.",
    permissions: ["observability.dashboard.read", "observability.logs.read", "workers.read", "security.events.read", "security.access.manage", "operators.read", "operators.deactivate", "audit.logs.read"],
  },
  {
    key: "observability_analyst",
    name: "Observability Analyst",
    description: "Read-only telemetry: dashboards, logs, metrics and traces.",
    permissions: [...READ_TELEMETRY],
  },
  {
    key: "support_engineer",
    name: "Support Engineer",
    description: "Investigates incidents from dashboards and logs.",
    permissions: ["observability.dashboard.read", "observability.logs.read", "observability.logs.live", "observability.metrics.read", "workers.read", "infrastructure.read"],
  },
  {
    key: "auditor",
    name: "Auditor",
    description: "Read-only access to audit trails, security events and operator records.",
    permissions: ["observability.dashboard.read", "security.events.read", "operators.read", "audit.logs.read"],
  },
];

export const COMMAND_OWNER_ROLE = "platform_owner";

export function isCommandPermission(value: string): value is CommandPermission {
  return (COMMAND_PERMISSIONS as readonly string[]).includes(value);
}

export function isCommandEnvironment(value: string): value is CommandEnvironment {
  return (COMMAND_ENVIRONMENTS as readonly string[]).includes(value);
}

/** Custom role keys: lower snake case, never colliding with a built-in role. */
export function isValidCustomRoleKey(key: string): boolean {
  return /^[a-z][a-z0-9_]{2,39}$/.test(key) && !COMMAND_BUILTIN_ROLES.some((role) => role.key === key);
}

/**
 * Delegation: an administrator may grant only permissions they hold themselves, and only a Platform
 * Owner may grant or alter the Platform Owner role.
 */
export function canDelegate(
  actor: { roles: readonly string[]; permissions: ReadonlySet<string> },
  target: { roleKey: string; permissions: readonly string[] },
): { ok: true } | { ok: false; reason: string } {
  if (target.roleKey === COMMAND_OWNER_ROLE && !actor.roles.includes(COMMAND_OWNER_ROLE)) {
    return { ok: false, reason: "Only a Platform Owner can assign or change the Platform Owner role" };
  }
  const exceeding = target.permissions.filter((permission) => !actor.permissions.has(permission));
  if (exceeding.length) {
    return { ok: false, reason: `The role grants permissions you do not hold: ${exceeding.join(", ")}` };
  }
  return { ok: true };
}

/** Navigation sections and the permission each one needs. Hiding is presentation only; the API enforces. */
export const COMMAND_SECTIONS = [
  { key: "overview", label: "Overview", path: "/command", permission: "observability.dashboard.read" },
  { key: "live", label: "Live Observability", path: "/command/live", permission: "observability.logs.read" },
  { key: "workers", label: "Workers & Services", path: "/command/workers", permission: "workers.read" },
  { key: "metrics", label: "Metrics & Analytics", path: "/command/metrics", permission: "observability.metrics.read" },
  { key: "tracing", label: "Distributed Tracing", path: "/command/tracing", permission: "observability.traces.read" },
  { key: "deployments", label: "Deployments & Releases", path: "/command/deployments", permission: "workers.read" },
  { key: "infrastructure", label: "Infrastructure", path: "/command/infrastructure", permission: "infrastructure.read" },
  { key: "security", label: "Security Centre", path: "/command/security", permission: "security.events.read" },
  { key: "incidents", label: "Incidents & Alerts", path: "/command/incidents", permission: "observability.dashboard.read" },
  { key: "operators", label: "Operator Management", path: "/command/operators", permission: "operators.read" },
  { key: "audit", label: "Audit & Compliance", path: "/command/audit", permission: "audit.logs.read" },
  { key: "configuration", label: "Platform Configuration", path: "/command/configuration", permission: "platform.settings.manage" },
] as const satisfies ReadonlyArray<{ key: string; label: string; path: string; permission: CommandPermission }>;
