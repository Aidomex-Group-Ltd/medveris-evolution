import type { DatabaseRouter, ShardAssignment, ShardRouter, Sql } from "@medveris/db";
import type { PersistedResponsibilityShadowResult, Role } from "@medveris/authz";
import type { AppConfig } from "./config.js";
import type { DicomwebClient } from "./integrations/dicomweb.js";
import type { FetchLike } from "./integrations/dhis2.js";
import type { FxProvider } from "./integrations/fx.js";
import type { EmailAdapter } from "./lib/email.js";
import type { StorageAdapter } from "./lib/storage.js";
import type { RequestAnnotations } from "./lib/observability.js";
import type { RateLimiter } from "./lib/rate-limit.js";
import type { RealtimePublisher } from "./realtime/publisher.js";
import type { CloudflareObservabilityClient } from "./observability/cloudflare-client.js";

export interface UserRecord {
  id: string;
  email: string;
  emailVerifiedAt: Date | null;
  displayName: string;
  givenName: string;
  familyName: string;
  status: string;
  totpSecretEnc: string | null;
  mfaEnrolledAt: Date | null;
  createdAt: Date;
}

export interface SessionRecord {
  id: string;
  userId: string;
  csrfToken: string;
  activeTenantId: string | null;
  mfaVerifiedAt: Date | null;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface MembershipRecord {
  id: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  roles: Role[];
  status: string;
  /** Shard directory entry for this facility; null when the directory has no row for it. */
  shard?: ShardAssignment | null;
  /** Department or unit that scoped roles on this membership are limited to. */
  scope?: MembershipScope;
  workspace?: WorkspaceSummary;
}

export interface MembershipScope {
  departmentId: string | null;
  unitId: string | null;
}

/** What kind of workspace this is, so navigation and the landing dashboard fit the unit. */
export interface WorkspaceSummary {
  workspaceKind: string;
  serviceCategory: string | null;
  /** Empty for workspaces created before module selection existed: every module is shown. */
  enabledModules: string[];
  /** Set only while an organization link is active. */
  organizationId: string | null;
}

export interface AuthContext {
  user: UserRecord;
  session: SessionRecord;
  memberships: MembershipRecord[];
  activeTenant: {
    id: string;
    name: string;
    slug: string;
    roles: Role[];
    membershipId: string;
    shard?: ShardAssignment | null;
    scope?: MembershipScope;
    workspace?: WorkspaceSummary;
  } | null;
  patientId: string | null;
  platformRoles: string[];
  mfaVerified: boolean;
  /** Membership id used by RLS write policies that need the caller's assigned row. */
  membershipId: string | null;
  /** Request-scoped comparison context; deliberately not passed to authorization decisions. */
  shadowAuthorization?: ResponsibilityShadowContext | null;
}

export interface ResponsibilityShadowContext {
  shadowOnly: true;
  composition: PersistedResponsibilityShadowResult;
  assignments: Array<{
    id: string;
    responsibilityCode: string;
    responsibilityName: string;
    clinical: boolean;
    scoped: boolean;
    status: string;
    sourceKind: string;
    sourceLegacyRole: string | null;
    scopeDepartmentId: string | null;
    scopeUnitId: string | null;
    startsAt: Date;
    expiresAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }>;
  permissionGrants: Array<{
    id: string;
    permissionCode: string;
    effect: string;
    scopeDepartmentId: string | null;
    scopeUnitId: string | null;
    status: string;
    startsAt: Date;
    expiresAt: Date | null;
    requestedAt: Date;
    approvedAt: Date | null;
    revokedAt: Date | null;
  }>;
}

export interface AppDeps {
  /** Primary (read-write) connection. */
  sql: Sql;
  /** Read routing; absent means every read uses `sql`. */
  db?: DatabaseRouter;
  shards?: ShardRouter;
  rateLimiter?: RateLimiter;
  realtime?: RealtimePublisher;
  config: AppConfig;
  email: EmailAdapter;
  storage: StorageAdapter;
  /** AI binding; absent means AI features are unavailable. */
  ai?: { run: (params: import("@medveris/ai").AiRunInput) => Promise<unknown> } | null;
  /** Optional hook for recording AI run outcomes; absent means runs are not logged. */
  logAiRun?: (result: import("@medveris/ai").AiRunResult, meta: Record<string, string | number | null>) => void;
  /** PACS client; absent means one is built from `config.dicomweb` when it is fully configured. */
  dicomweb?: DicomwebClient | null;
  /** Transport for facility DHIS2 connections; tests inject a fake server. */
  dhis2Transport?: FetchLike;
  /** Transport for Yo! Payments; tests inject a fake gateway. */
  yoTransport?: FetchLike;
  /** Transport for LivePay; tests inject a fake gateway. LivePay has no test mode. */
  livepayTransport?: FetchLike;
  /** Exchange-rate provider; absent means one is built from `config.fx`. Tests inject a test double. */
  fxProvider?: FxProvider | null;
  /** Cloudflare observability proxy; absent means one is built from `config.cloudflare` per request. */
  cloudflareObservability?: CloudflareObservabilityClient | null;
  /** Command Centre telemetry client; injectable for tests. */
  commandTelemetry?: import("./command/telemetry.js").CommandTelemetryClient | null;
}

export interface AppVariables {
  deps: AppDeps;
  auth: AuthContext | null;
  correlationId: string;
  annotations: RequestAnnotations;
}

/** Dependencies shared by every request; `sql` is omitted when each request binds its own client. */
export type AppBaseDeps = Omit<AppDeps, "sql"> & { sql?: Sql };

/** Outcomes the Worker reads back after the router returns, e.g. to drive the database breaker. */
export interface RequestState {
  databaseUnavailable: boolean;
}

export interface AppBindings {
  /** Per-request dependencies. Workers must not share database sockets between requests. */
  requestDeps?: AppDeps;
  requestState?: RequestState;
  /** Workers execution context, present only on Cloudflare; used for background cache writes. */
  waitUntil?: (promise: Promise<unknown>) => void;
}

export type AppEnv = { Bindings: AppBindings; Variables: AppVariables };
