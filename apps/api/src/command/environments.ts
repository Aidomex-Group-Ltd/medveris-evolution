import type { CommandEnvironment } from "@medveris/authz";

/**
 * The Medveris resources the Command Centre is authorized to observe, per environment. Discovery
 * calls Cloudflare for live state; this manifest only scopes it to Medveris resources and maps
 * them to environments. tests/unit/command-environments.test.ts keeps it equal to wrangler.jsonc.
 */
export interface CommandEnvironmentManifest {
  environment: CommandEnvironment;
  script: string;
  hostnames: string[];
  hyperdrive: Array<{ binding: string; id: string }>;
  r2Buckets: string[];
  queues: string[];
  kvNamespaces: string[];
  durableObjectClasses: string[];
}

export const COMMAND_ENVIRONMENT_MANIFEST: Record<CommandEnvironment, CommandEnvironmentManifest> = {
  production: {
    environment: "production",
    script: "medveris-production",
    hostnames: ["medveris.online", "observability.medveris.online"],
    hyperdrive: [
      { binding: "HYPERDRIVE", id: "6e4306de01004ce692878c7a61899fb7" },
      { binding: "HYPERDRIVE_JOBS", id: "4c4c1c38a5ea41ad9ac7b38489dd8838" },
    ],
    r2Buckets: ["medveris-production-uploads"],
    queues: ["medveris-production-jobs", "medveris-production-jobs-dlq"],
    kvNamespaces: [],
    durableObjectClasses: ["RateLimiterObject", "RealtimeHub"],
  },
  staging: {
    environment: "staging",
    script: "medveris-staging",
    hostnames: [],
    hyperdrive: [
      { binding: "HYPERDRIVE", id: "b1a50559cc544d74b530798c903d20d8" },
      { binding: "HYPERDRIVE_JOBS", id: "5b4d2b485aaa4e40a0e6c1471cc909d5" },
    ],
    r2Buckets: ["medveris-staging-uploads"],
    queues: ["medveris-staging-jobs", "medveris-staging-jobs-dlq"],
    kvNamespaces: [],
    durableObjectClasses: ["RateLimiterObject", "RealtimeHub"],
  },
};

export function manifestFor(environment: CommandEnvironment): CommandEnvironmentManifest {
  return COMMAND_ENVIRONMENT_MANIFEST[environment];
}

export function environmentOfScript(script: string): CommandEnvironment | null {
  for (const manifest of Object.values(COMMAND_ENVIRONMENT_MANIFEST)) {
    if (manifest.script === script) return manifest.environment;
  }
  return null;
}
