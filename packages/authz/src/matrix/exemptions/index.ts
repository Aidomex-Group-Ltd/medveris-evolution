import type { NonPermissionEndpoint } from "../types/index.js";

/**
 * Intentional non-permission endpoints — explicitly listed so matrix coverage
 * can be audited without treating them as permission-protected.
 *
 * These are the routes that have authentication, rate-limit, flow-token or
 * self-scope controls but do not carry a canonical permission mapping.
 */
export const NON_PERMISSION_ENDPOINTS: readonly NonPermissionEndpoint[] = [
  {
    routeFile: "public.ts",
    routePatterns: ["GET /health/live", "GET /public/config", "GET /public/facilities", "GET /public/ai/status", "GET /public/terminology/status", "POST /public/terminology/status"],
    kind: "public",
    controls: ["intentional-public", "read-only", "rate-limit/cache"],
  },
  {
    routeFile: "ops.ts",
    routePatterns: ["GET /health/ready"],
    kind: "health",
    controls: ["intentional-public", "non-sensitive aggregate", "timeout"],
  },
  {
    routeFile: "legal.ts",
    routePatterns: ["GET /public/legal", "GET /public/legal/:kind"],
    kind: "public",
    controls: ["intentional-public", "published-release-digest"],
  },
  {
    routeFile: "legal.ts",
    routePatterns: ["GET /me/legal", "POST /me/legal/accept"],
    kind: "authenticated-self",
    controls: ["requireAuth", "self-scope", "append-only-acceptance"],
  },
  {
    routeFile: "payment-callbacks.ts",
    routePatterns: ["POST /public/payments/livepay/webhook", "POST /public/payments/yo/notifications", "POST /public/payments/yo/subscriptions", "POST /public/payments/yo/failures", "POST /public/payments/yo/subscriptions/failures"],
    kind: "webhook",
    controls: ["signature-verification", "provider-reference-tenant-resolution", "idempotency", "rate-limit"],
  },
  {
    routeFile: "auth.ts",
    routePatterns: ["POST /auth/login", "POST /auth/login/mfa", "POST /auth/register/patient", "POST /auth/register/workspace", "POST /auth/register/facility", "POST /auth/forgot-password", "POST /auth/reset-password", "POST /auth/verify-email", "POST /auth/login/mfa/email", "POST /auth/invitations/register", "POST /auth/invitations/accept", "POST /auth/invitations/status", "POST /auth/invitations/decline", "GET /auth/organizations/search", "POST /auth/join-codes/lookup"],
    kind: "flow-token",
    controls: ["rate-limit", "token-verification", "csrf-exemption-by-design", "server-side-tenant-resolution", "minimal-disclosure"],
  },
  {
    routeFile: "auth.ts",
    routePatterns: ["GET /auth/session", "POST /auth/logout", "POST /auth/mfa/enroll/start", "POST /auth/mfa/enroll/verify", "POST /auth/verify-email/resend", "GET /auth/totp/dev"],
    kind: "authenticated-self",
    controls: ["requireAuth", "self-scope", "session-revocation", "dev-only-guard"],
  },
  {
    routeFile: "me.ts",
    routePatterns: ["GET /me/sessions", "DELETE /me/sessions/:id", "GET /me/facilities", "POST /me/context", "GET /me/access-history"],
    kind: "authenticated-self",
    controls: ["requireAuth", "self-scope", "membership-validation", "audit"],
  },
  {
    // Medveris Command Centre: a separate operator plane with its own RBAC (migration 179), not facility
    // or legacy platform_operator authorization. Every route is enforced by requireCommand (identity,
    // MFA, active operator, step-up command session, named command permission and environment) or, for
    // status/access-request/invitation/step-up, by the identity and assurance gate. Subscriptions are
    // never consulted.
    routeFile: "command.ts",
    routePatterns: [
      "GET /command/auth/status",
      "POST /command/auth/step-up",
      "POST /command/auth/sign-out",
      "POST /command/access-requests",
      "POST /command/invitations/accept",
      "GET /command/operators",
      "POST /command/operators/:userId/approve",
      "POST /command/operators/:userId/reject",
      "PUT /command/operators/:userId/roles",
      "POST /command/operators/:userId/suspend",
      "POST /command/operators/:userId/reactivate",
      "POST /command/operators/:userId/sessions/revoke",
      "GET /command/invitations",
      "POST /command/invitations",
      "POST /command/invitations/:id/revoke",
      "GET /command/rbac",
      "POST /command/rbac/roles",
      "PUT /command/rbac/roles/:key",
      "DELETE /command/rbac/roles/:key",
      "GET /command/overview",
      "GET /command/stream",
      "GET /command/workers",
      "GET /command/deployments",
      "GET /command/metrics",
      "GET /command/logs",
      "GET /command/logs/export",
      "GET /command/logs/live",
      "GET /command/traces",
      "GET /command/issues",
      "GET /command/incidents",
      "GET /command/infrastructure",
      "GET /command/security",
      "GET /command/audit",
      "GET /command/configuration",
    ],
    kind: "authenticated-self",
    controls: ["requireAuth", "mfa", "command-operator", "command-session", "command-permission", "command-environment", "audit"],
  },
  {
    routeFile: "notifications.ts",
    routePatterns: ["GET /notifications", "GET /notifications/summary", "POST /notifications/:id/read", "POST /notifications/read-all"],
    kind: "authenticated-self",
    controls: ["requireAuth", "RLS-recipient-self-scope"],
  },
  {
    routeFile: "realtime.ts",
    routePatterns: ["POST /realtime/tickets", "GET /realtime/connect"],
    kind: "authenticated-self",
    controls: ["requireAuth", "MFA-when-tenant-active", "rate-limit", "server-derived-channel-scope"],
  },
  {
    routeFile: "app.ts",
    routePatterns: ["GET /api/health"],
    kind: "health",
    controls: ["intentional-public", "non-sensitive liveness"],
  },
  {
    routeFile: "care-billing.ts",
    routePatterns: ["GET /public/billing-documents/:token"],
    kind: "flow-token",
    controls: ["hashed-token", "expiry<=168h", "revocable", "rate-limit", "audit-on-read", "feature-flag"],
    notes: "Reads one immutable billing snapshot; unknown, expired and revoked tokens are indistinguishable.",
  },
  {
    routeFile: "me.ts",
    routePatterns: ["GET /me/capabilities"],
    kind: "authenticated-self",
    controls: ["requireAuth", "self-scope", "read-only shadow report"],
  },
];
