/**
 * Canonical adapter lifecycle.
 *
 * The lifecycle is deliberately stricter than "the environment variable is set". A configured endpoint
 * with no conformance run is CONFIGURED_NOT_VERIFIED; a live, unverified adapter is never reported as
 * OPERATIONAL. Sandbox endpoints are AVAILABLE for development but are never OPERATIONAL.
 *
 * This module is pure so the mapping can be unit-tested without a database, a network or secrets.
 */

export const ADAPTER_LIFECYCLE_STATES = [
  "NOT_CONFIGURED",
  "CONFIGURED_NOT_VERIFIED",
  "VERIFICATION_FAILED",
  "AVAILABLE",
  "OPERATIONAL",
  "DEGRADED",
  "DISABLED",
] as const;

export type AdapterLifecycleState = (typeof ADAPTER_LIFECYCLE_STATES)[number];

export type AdapterMode = "off" | "sandbox" | "live";

export interface AdapterVerificationSnapshot {
  outcome: "passed" | "failed";
  finishedAt: string;
  mode: AdapterMode;
  failure?: string | null;
}

export interface AdapterLifecycleInput {
  /** The environment feature flag requests the integration. */
  requested: boolean;
  mode: AdapterMode;
  /** An adapter for this mode exists in this release. */
  adapterImplemented: boolean;
  /** Configuration errors that prevent any connection attempt. */
  configurationProblems: string[];
  /** A passing conformance run is required before live use. */
  requiresVerification: boolean;
  /** The adapter is documented as usable once requested and configured (still not OPERATIONAL unverified). */
  availableWhenConfigured: boolean;
  /** Enabled per deployment, but each facility must prove its own eligibility and connection. */
  facilityScoped: boolean;
  /** A platform operator locally disabled the adapter. */
  disabledByOperator: boolean;
  verification: AdapterVerificationSnapshot | null;
  /** Maximum accepted age for a passing run. */
  verificationMaxAgeMs: number;
  /** A passing run exists before the latest failed/expired run. */
  hadPriorSuccess: boolean;
  nowMs?: number;
}

export interface AdapterLifecycle {
  state: AdapterLifecycleState;
  label: string;
  /** True only for a live, verified connection. Sandbox and facility-scoped connectors are never operational. */
  operational: boolean;
  /** A live conformance run has passed within the accepted age. */
  verified: boolean;
  /** Human-readable reasons the adapter is not OPERATIONAL. */
  missingPreconditions: string[];
  /** The single next operator action that would move the adapter forward. */
  nextAction: string;
}

const LABELS: Readonly<Record<AdapterLifecycleState, string>> = Object.freeze({
  NOT_CONFIGURED: "Not configured",
  CONFIGURED_NOT_VERIFIED: "Configured, not verified",
  VERIFICATION_FAILED: "Verification failed",
  AVAILABLE: "Available (not verified live)",
  OPERATIONAL: "Operational",
  DEGRADED: "Degraded",
  DISABLED: "Disabled",
});

function age(iso: string, nowMs: number): number {
  const finished = Date.parse(iso);
  return Number.isFinite(finished) ? nowMs - finished : Number.POSITIVE_INFINITY;
}

export function resolveAdapterLifecycle(input: AdapterLifecycleInput): AdapterLifecycle {
  const now = input.nowMs ?? Date.now();
  const result = (
    state: AdapterLifecycleState,
    missingPreconditions: string[],
    nextAction: string,
    flags: { operational?: boolean; verified?: boolean } = {},
  ): AdapterLifecycle => ({
    state,
    label: LABELS[state],
    operational: flags.operational ?? false,
    verified: flags.verified ?? false,
    missingPreconditions,
    nextAction,
  });

  if (input.disabledByOperator) {
    return result("DISABLED", ["a platform operator has disabled this adapter for the deployment"], "Review the disable reason and enable the adapter when the problem is resolved.");
  }
  if (!input.requested) {
    return result("NOT_CONFIGURED", ["the environment feature flag does not request this integration"], "Decide whether this integration is required, then request it in the deployment configuration.");
  }
  if (input.mode === "off") {
    return result("DISABLED", ["the integration mode is set to off for this deployment"], "Set the integration mode to sandbox for development or live for production, with operator approval.");
  }
  if (!input.adapterImplemented) {
    return result("NOT_CONFIGURED", ["no adapter for this integration exists in this release"], "Agree the vendor interface specification; the adapter must be implemented before it can be configured.");
  }
  if (input.configurationProblems.length) {
    return result("NOT_CONFIGURED", input.configurationProblems, "Complete the required configuration and credentials, then validate the configuration.");
  }
  if (input.mode === "sandbox") {
    return result(
      "AVAILABLE",
      ["a sandbox endpoint proves the adapter code only; it is never a live provider connection"],
      "Run the connection lifecycle in a non-production environment with a real vendor sandbox, then verify before production activation.",
    );
  }

  const verification = input.verification;
  // A sandbox run proves the code path, not the live endpoint, so it can never satisfy live use.
  const fresh = verification !== null
    && verification.outcome === "passed"
    && verification.mode === input.mode
    && age(verification.finishedAt, now) <= input.verificationMaxAgeMs;

  if (input.requiresVerification) {
    if (!verification) {
      return result(
        "CONFIGURED_NOT_VERIFIED",
        ["a passing conformance run against the configured endpoint is required"],
        "Run the conformance test as a platform operator. The adapter is not operational until it passes.",
      );
    }
    if (verification.outcome === "failed") {
      return result(
        input.hadPriorSuccess ? "DEGRADED" : "VERIFICATION_FAILED",
        [verification.failure?.trim() || "the last conformance run failed"],
        "Read the failed checks, correct the configuration or endpoint, and run the conformance test again.",
      );
    }
    if (!fresh) {
      return result(
        "DEGRADED",
        [`the last passing run is older than ${Math.round(input.verificationMaxAgeMs / 86_400_000)} days`],
        "Run the conformance test again to refresh the verification.",
      );
    }
    return result(
      "OPERATIONAL",
      [],
      "No action required. Continue monitoring health checks and re-run conformance before the verification expires.",
      { operational: true, verified: true },
    );
  }

  if (input.availableWhenConfigured) {
    if (fresh) {
      return result("OPERATIONAL", [], "No action required. Continue monitoring health checks.", { operational: true, verified: true });
    }
    return result(
      "CONFIGURED_NOT_VERIFIED",
      ["the endpoint is configured but no passing verification has been recorded"],
      "Validate configuration and run the provider test before treating this integration as operational.",
    );
  }

  if (input.facilityScoped) {
    return result(
      "AVAILABLE",
      ["the deployment connector is enabled; each facility must still pass its own connection test"],
      "Verify facility eligibility and run the per-facility connection test.",
    );
  }

  return result(
    "AVAILABLE",
    ["the adapter is configured, but no conformance requirement is defined for this integration"],
    "Define and record the conformance checks required for this integration.",
  );
}
