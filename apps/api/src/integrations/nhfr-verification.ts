import type { AppConfig } from "../config.js";
import { lookupNhfrFacility, nhfrConfigProblems } from "./nhfr.js";
import type { VerificationRun } from "./verification.js";

export async function runNhfrVerification(config: AppConfig, facilityId: string): Promise<VerificationRun> {
  const checks: VerificationRun["checks"] = [];
  const problems = nhfrConfigProblems(config);
  checks.push({ name: "configuration", passed: problems.length === 0, detail: problems.length ? problems.join("; ") : "NHFR endpoint is configured", durationMs: 0 });
  if (problems.length) return { outcome: "failed", checks };
  const started = Date.now();
  try {
    const facility = await lookupNhfrFacility(config, facilityId);
    checks.push({
      name: "facility-lookup",
      passed: true,
      detail: `NHFR answered for facility ${facilityId}${facility.name ? ` (${facility.name})` : ""}. Registry identity was returned by the configured endpoint.`,
      durationMs: Date.now() - started,
    });
    return { outcome: "passed", checks };
  } catch (error) {
    checks.push({ name: "facility-lookup", passed: false, detail: error instanceof Error ? error.message : "NHFR lookup failed", durationMs: Date.now() - started });
    return { outcome: "failed", checks };
  }
}
