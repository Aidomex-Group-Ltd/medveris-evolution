import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseWranglerConfig } from "../../scripts/staging-gate.mjs";
import { COMMAND_ENVIRONMENT_MANIFEST, environmentOfScript } from "../../apps/api/src/command/environments";
import { isCommandPlanePath } from "../../apps/api/src/lib/billing-middleware";
import { COMMAND_BUILTIN_ROLES, COMMAND_PERMISSIONS, COMMAND_SECTIONS, canDelegate } from "../../packages/authz/src/command";

type WranglerEnv = {
  name: string;
  routes?: Array<{ pattern: string }>;
  hyperdrive?: Array<{ binding: string; id: string }>;
  r2_buckets?: Array<{ bucket_name: string }>;
  queues?: { producers?: Array<{ queue: string }> };
  durable_objects?: { bindings?: Array<{ class_name: string }> };
};

const wrangler = parseWranglerConfig(readFileSync("wrangler.jsonc", "utf8")) as { env: Record<string, WranglerEnv> };

describe("Command Centre environment manifest", () => {
  for (const [environment, manifest] of Object.entries(COMMAND_ENVIRONMENT_MANIFEST)) {
    it(`${environment} matches wrangler.jsonc`, () => {
      const env = wrangler.env[environment]!;
      expect(env, `wrangler env ${environment}`).toBeDefined();
      expect(manifest.script).toBe(env.name);
      expect(manifest.hostnames.sort()).toEqual((env.routes ?? []).map((route) => route.pattern.replace(/\/\*$/, "")).sort());
      expect(manifest.hyperdrive).toEqual((env.hyperdrive ?? []).map(({ binding, id }) => ({ binding, id })));
      expect(manifest.r2Buckets).toEqual((env.r2_buckets ?? []).map((bucket) => bucket.bucket_name));
      expect(manifest.queues.sort()).toEqual((env.queues?.producers ?? []).map((producer) => producer.queue).sort());
      expect(manifest.durableObjectClasses.sort()).toEqual([...new Set((env.durable_objects?.bindings ?? []).map((binding) => binding.class_name))].sort());
      expect(environmentOfScript(env.name)).toBe(environment);
    });
  }

  it("does not map unrelated scripts", () => {
    expect(environmentOfScript("someone-else")).toBeNull();
  });
});

describe("Command Centre plane", () => {
  it("is exempt from tenant subscription and usage metering by exact path prefix", () => {
    expect(isCommandPlanePath("/api/v1/command")).toBe(true);
    expect(isCommandPlanePath("/api/v1/command/overview")).toBe(true);
    expect(isCommandPlanePath("/api/v1/commander")).toBe(false);
    expect(isCommandPlanePath("/api/v1/patients")).toBe(false);
  });

  it("defines 19 permissions, 8 built-in roles and 12 sections backed by real permissions", () => {
    expect(COMMAND_PERMISSIONS).toHaveLength(19);
    expect(COMMAND_BUILTIN_ROLES).toHaveLength(8);
    expect(COMMAND_SECTIONS).toHaveLength(12);
    for (const section of COMMAND_SECTIONS) expect(COMMAND_PERMISSIONS).toContain(section.permission);
    for (const role of COMMAND_BUILTIN_ROLES) for (const permission of role.permissions) expect(COMMAND_PERMISSIONS).toContain(permission);
  });

  it("only lets a platform owner delegate the owner role", () => {
    const admin = COMMAND_BUILTIN_ROLES.find((role) => role.key === "platform_administrator")!;
    const owner = COMMAND_BUILTIN_ROLES.find((role) => role.key === "platform_owner")!;
    const actor = { roles: [admin.key], permissions: new Set<string>(admin.permissions) };
    expect(canDelegate(actor, { roleKey: owner.key, permissions: [...owner.permissions] }).ok).toBe(false);
    expect(canDelegate({ roles: [owner.key], permissions: new Set<string>(owner.permissions) }, { roleKey: admin.key, permissions: [...admin.permissions] }).ok).toBe(true);
  });
});
