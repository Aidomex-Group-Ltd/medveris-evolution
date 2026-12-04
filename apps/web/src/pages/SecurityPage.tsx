import { useNavigate } from "react-router-dom";
import { Badge, Button, Card, EmptyState, ErrorState, LoadingState, Notice, PageHeader, Table } from "@medveris/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useQuery } from "../lib/useQuery";

interface SessionRow {
  id: string;
  activeTenantId: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
  userAgent: string | null;
  current: boolean;
}

interface ShadowCapabilities {
  shadowOnly: true;
  roles: string[];
  scope: { departmentId: string | null; unitId: string | null } | null;
  legacyPermissions: string[];
  responsibilityProjection: {
    responsibilityCodes: string[];
    responsibilityPermissions: string[];
    compatibilityPermissions: string[];
    matchesLegacyBundle: boolean;
    missingPermissions: string[];
    additionalPermissions: string[];
  };
  shadowComposition: {
    permissions: string[];
    expectedResponsibilities: string[];
    persistedLegacyResponsibilities: string[];
    missingResponsibilities: string[];
    additionalResponsibilities: string[];
    missingPermissions: string[];
    additionalPermissions: string[];
    exceedsCeiling: string[];
    scopeViolations: Array<{ source: string; code: string }>;
    scopedGrantEffects: Array<{ permissionCode: string; effect: "allow" | "deny" }>;
    matchesLegacyBundle: boolean;
  };
  assignments: Array<{
    id: string;
    responsibilityCode: string;
    responsibilityName: string;
    status: string;
    sourceKind: string;
    sourceLegacyRole: string | null;
    scopeDepartmentId: string | null;
    scopeUnitId: string | null;
    expiresAt: string | null;
  }>;
  permissionGrants: Array<{
    id: string;
    permissionCode: string;
    effect: string;
    status: string;
    expiresAt: string | null;
  }>;
}

export function SecurityPage() {
  const { me, switchTenant, logout } = useAuth();
  const navigate = useNavigate();
  const sessions = useQuery<{ sessions: SessionRow[] }>("/me/sessions");
  const capabilities = useQuery<ShadowCapabilities>(me?.activeTenant ? "/me/capabilities" : null);
  const reload = () => {
    sessions.reload();
  };

  async function changeTenant(tenantId: string) {
    await switchTenant(tenantId);
    navigate("/", { replace: true });
  }

  async function revoke(id: string) {
    if (!window.confirm("Revoke this session? The device will need to sign in again.")) return;
    await api(`/me/sessions/${id}`, { method: "DELETE" });
    reload();
  }

  return (
    <div className="mv-stack">
      <PageHeader eyebrow="Account security" title="Session and facility context" description="Each request carries one explicit active facility. Switching contexts re-evaluates entitlement and clears patient-specific page state." />
      <div className="mv-grid mv-grid--2">
        <Card title="Facility memberships" description="Only active, current memberships can become an active context.">
          {!me?.memberships.length ? <EmptyState title="No memberships" description="Your account has no active facility membership." /> : (
            <div className="mv-stack">
              {me.memberships.map((membership) => (
                <div key={membership.id} className="mv-spread mv-note">
                  <div><strong>{membership.tenantName}</strong><div className="mv-small mv-muted">{membership.roles.join(", ")}</div></div>
                  {me.activeTenant?.id === membership.tenantId ? <Badge tone="success">active</Badge> : <Button size="sm" variant="secondary" onClick={() => void changeTenant(membership.tenantId)}>Switch</Button>}
                </div>
              ))}
            </div>
          )}
        </Card>
        <Card title="Security posture">
          <ul className="mv-small mv-muted" style={{ paddingLeft: 18, lineHeight: 1.8 }}>
            <li>MFA enrolled: <strong>{me?.user.mfaEnrolled ? "yes" : "no"}</strong></li>
            <li>MFA verified this session: <strong>{me?.user.mfaVerified ? "yes" : "no"}</strong></li>
            <li>Session cookie is HttpOnly and SameSite Strict; CSRF token is held in memory only.</li>
            <li>No chart data is stored in localStorage or a service worker cache.</li>
            <li>Clinical API responses require no-store and are audited before return.</li>
          </ul>
          <div className="mv-row" style={{ marginTop: 12 }}><Button variant="secondary" onClick={async () => { await logout(); navigate("/login", { replace: true }); }}>Sign out everywhere on this device</Button></div>
        </Card>
      </div>
      <Card title="Sessions" description="Revocation takes effect on the next request. Role changes and membership removal also revoke affected sessions.">
        {sessions.loading ? <LoadingState /> : sessions.error ? <ErrorState message={sessions.error} onRetry={sessions.reload} /> : !sessions.data?.sessions.length ? <EmptyState title="No sessions" description="No sessions found." /> : (
          <Table head={["Session", "Created", "Expires", "Status", ""]} caption="Account sessions">
            {sessions.data.sessions.map((session) => (
              <tr key={session.id}>
                <td>{session.current ? <Badge tone="success">current</Badge> : <Badge tone="neutral">other device</Badge>}<div className="mv-small mv-muted">{session.userAgent ?? "unknown client"}</div></td>
                <td>{new Date(session.createdAt).toLocaleString()}</td>
                <td>{new Date(session.expiresAt).toLocaleString()}</td>
                <td>{session.revokedAt ? <Badge tone="danger">revoked</Badge> : <Badge tone="success">active</Badge>}</td>
                <td>{!session.current && !session.revokedAt ? <Button size="sm" variant="danger" onClick={() => void revoke(session.id)}>Revoke</Button> : null}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {me?.activeTenant ? (
        <Card title="Role and responsibility comparison" description="This is a shadow-only comparison. It does not grant, remove or enforce any permission.">
          {capabilities.loading ? <LoadingState label="Loading capability comparison" /> : capabilities.error ? <ErrorState message={capabilities.error} onRetry={capabilities.reload} /> : capabilities.data ? (
            <div className="mv-stack">
              <Notice tone="warning" title="Not an authorization source">
                Legacy role permissions remain authoritative. Responsibility and permission-grant records are shown for review only.
              </Notice>
              <div className="mv-grid mv-grid--3">
                <div className="mv-stat"><span>Legacy roles</span><strong>{capabilities.data.roles.length}</strong><span>{capabilities.data.roles.join(", ")}</span></div>
                <div className="mv-stat"><span>Candidate responsibilities</span><strong>{capabilities.data.responsibilityProjection.responsibilityCodes.length}</strong><span>{capabilities.data.assignments.length} persisted shadow records</span></div>
                <div className="mv-stat"><span>Persisted shadow parity</span><strong>{capabilities.data.shadowComposition.matchesLegacyBundle ? "Matched" : "Review"}</strong><span>{capabilities.data.shadowComposition.missingPermissions.length} missing · {capabilities.data.shadowComposition.additionalPermissions.length} additional</span></div>
              </div>
              {capabilities.data.shadowComposition.missingResponsibilities.length || capabilities.data.shadowComposition.exceedsCeiling.length || capabilities.data.shadowComposition.scopeViolations.length ? (
                <Notice tone="warning" title="Shadow parity needs review">
                  {capabilities.data.shadowComposition.missingResponsibilities.length} missing responsibility mappings · {capabilities.data.shadowComposition.exceedsCeiling.length} permissions outside the legacy ceiling · {capabilities.data.shadowComposition.scopeViolations.length} scope violations.
                </Notice>
              ) : null}
              {capabilities.data.shadowComposition.scopedGrantEffects.length ? (
                <p className="mv-small mv-muted">
                  {capabilities.data.shadowComposition.scopedGrantEffects.length} scoped permission effects are reported separately and do not alter the workspace-wide shadow permission set.
                </p>
              ) : null}
              <p className="mv-small mv-muted">
                Scope: department {capabilities.data.scope?.departmentId ?? "unrestricted"} · unit {capabilities.data.scope?.unitId ?? "unrestricted"}
              </p>
              {capabilities.data.assignments.length ? (
                <Table head={["Responsibility", "Status", "Source", "Scope", "Expires"]} caption="Shadow responsibility assignments">
                  {capabilities.data.assignments.map((row) => (
                    <tr key={row.id}>
                      <td><strong>{row.responsibilityName}</strong><div className="mv-small mv-muted">{row.responsibilityCode}</div></td>
                      <td><Badge tone={row.status === "shadow" ? "info" : "neutral"}>{row.status}</Badge></td>
                      <td>{row.sourceKind}{row.sourceLegacyRole ? ` · ${row.sourceLegacyRole}` : ""}</td>
                      <td className="mv-small">{row.scopeDepartmentId ?? "all departments"} · {row.scopeUnitId ?? "all units"}</td>
                      <td>{row.expiresAt ? new Date(row.expiresAt).toLocaleString() : "No expiry"}</td>
                    </tr>
                  ))}
                </Table>
              ) : <EmptyState title="No persisted responsibilities" description="No shadow assignments are currently recorded for this membership." />}
              {capabilities.data.permissionGrants.length ? (
                <Table head={["Permission", "Effect", "Status", "Expires"]} caption="Permission grant records">
                  {capabilities.data.permissionGrants.map((grant) => (
                    <tr key={grant.id}>
                      <td>{grant.permissionCode}</td><td>{grant.effect}</td><td>{grant.status}</td>
                      <td>{grant.expiresAt ? new Date(grant.expiresAt).toLocaleString() : "No expiry"}</td>
                    </tr>
                  ))}
                </Table>
              ) : null}
            </div>
          ) : null}
        </Card>
      ) : null}
      <Notice tone="info" title="Downtime procedure">If the API or database is unavailable, do not capture clinical notes in untracked files. Use the facility's approved downtime form and reconcile it through an attributed, reasoned workflow after service restoration.</Notice>
    </div>
  );
}
