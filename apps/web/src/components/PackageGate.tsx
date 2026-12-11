import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { minimumPackageFor, type PackageEntitlement } from "@medveris/domain";
import { LoadingState, Notice } from "@medveris/ui";
import { useQuery } from "../lib/useQuery";

interface BillingStatus {
  enforcement?: "off" | "notify" | "enforce";
  package: { code: string; name: string; entitlements: string[] } | null;
}

/**
 * Front-end counterpart of the server-side package entitlement guard. It never decides access on its
 * own: the API remains authoritative. It keeps a module page from loading data the account cannot use
 * and shows the package that includes it, with a link to review an upgrade.
 *
 * Like the API guard, it only applies when platform billing enforcement is "enforce". Under "off" or
 * "notify" every module stays open, so deploying the packages never hides a module before the owner
 * switches enforcement on.
 */
export function PackageGate({ entitlement, feature, children }: {
  entitlement: PackageEntitlement;
  feature: string;
  children: ReactNode;
}) {
  const status = useQuery<BillingStatus>("/billing/status");
  // While the status loads, or for an account without a subscription, render the page: the API guard
  // still refuses anything the package does not include.
  if (status.loading && !status.data) return <LoadingState label="Checking your package" variant="page" />;
  if (status.data?.enforcement !== "enforce") return <>{children}</>;
  if (!status.data.package || status.data.package.entitlements.includes(entitlement)) return <>{children}</>;
  const required = minimumPackageFor(entitlement);
  return (
    <Notice tone="warning" title={`${feature} is not included in ${status.data.package.name}`}>
      {feature} is included in {required?.name ?? "a higher package"}. Your existing patient records stay
      available. <Link to="/subscription">Review packages and upgrade</Link> to use this module.
    </Notice>
  );
}
