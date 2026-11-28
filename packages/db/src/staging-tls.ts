import { X509Certificate } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

const STAGING_CA_PATH = resolve(homedir(), ".config/medveris/staging/aiven-ca.pem");

export function loadStagingDatabaseCa(): string {
  if (process.env.APP_ENV !== "staging") {
    throw new Error("The staging database CA can only be loaded when APP_ENV=staging");
  }
  if ((statSync(STAGING_CA_PATH).mode & 0o777) !== 0o600) {
    throw new Error("The protected staging database CA must have mode 0600");
  }
  const pem = readFileSync(STAGING_CA_PATH, "utf8");
  const certificate = new X509Certificate(pem);
  const now = Date.now();
  if (!certificate.ca || Date.parse(certificate.validFrom) > now || Date.parse(certificate.validTo) < now) {
    throw new Error("The staging database CA is not a currently valid CA certificate");
  }
  return pem;
}
