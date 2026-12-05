import { useEffect, useState } from "react";
import { api } from "./api";
import type { PublicConfig } from "./types";

export interface AppEnvironment {
  /** The server's APP_ENV, or null until /public/config answers. */
  appEnv: string | null;
  /** The environment holds synthetic demonstration data. False until known, so demo content never shows by default. */
  synthetic: boolean;
  /** Production deployment still holding only synthetic demonstration data. Server-controlled; user settings cannot hide the banner. */
  syntheticData: boolean;
  /** Local development or tests, the only environments where development sign-in helpers can be enabled. */
  local: boolean;
  /** The server serves local-development authenticator codes. False until known, so no helper is offered by default. */
  devTotpCodes: boolean;
}

const LOCAL_ENVIRONMENTS = new Set(["development", "test"]);

let request: Promise<PublicConfig> | null = null;

function publicConfig(): Promise<PublicConfig> {
  request ??= api<PublicConfig>("/public/config").catch((error: unknown) => {
    request = null;
    throw error;
  });
  return request;
}

export function describeEnvironment(appEnv: string | null, devTotpCodes = false, syntheticData = false): AppEnvironment {
  return {
    appEnv,
    synthetic: appEnv !== null && appEnv !== "production",
    syntheticData,
    local: appEnv !== null && LOCAL_ENVIRONMENTS.has(appEnv),
    devTotpCodes: appEnv !== null && appEnv !== "production" && devTotpCodes,
  };
}

export function useAppEnvironment(): AppEnvironment {
  const [state, setState] = useState<{ appEnv: string | null; devTotpCodes: boolean; syntheticData: boolean }>({ appEnv: null, devTotpCodes: false, syntheticData: false });
  useEffect(() => {
    let active = true;
    publicConfig()
      .then((config) => {
        if (active) setState({ appEnv: config.appEnv, devTotpCodes: config.devTotpCodes === true, syntheticData: config.syntheticData === true });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  return describeEnvironment(state.appEnv, state.devTotpCodes, state.syntheticData);
}

/** A server feature flag from /public/config. False until known, so flagged surfaces stay off by default. */
export function useFeatureFlag(name: string): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    publicConfig()
      .then((config) => {
        if (active) setEnabled(config.features?.[name] === true);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [name]);
  return enabled;
}
