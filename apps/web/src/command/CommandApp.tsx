import { createContext, useCallback, useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { COMMAND_BUILTIN_ROLES, COMMAND_OWNER_ROLE, COMMAND_SECTIONS, type CommandPermission } from "@medveris/authz/command";
import { api, errorMessage } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  CommandProvider,
  commandAction,
  OverviewCtx,
  type LiveOverview,
  Notice,
  Status,
  useCommand,
  useEventStream,
  roleName,
  type CommandStatus,
  type StreamState,
} from "./core";
import {
  AuditPage,
  ConfigurationPage,
  DeploymentsPage,
  IncidentsPage,
  InfrastructurePage,
  LivePage,
  MetricsPage,
  OperatorsPage,
  OverviewPage,
  SecurityPage,
  TracingPage,
  WorkersPage,
} from "./pages";
import "./command.css";

const INVITE_KEY = "mv-command-invite";


function useTheme(): [string, () => void] {
  const [theme, setTheme] = useState(() => window.localStorage.getItem("mv-command-theme") ?? "dark");
  const toggle = useCallback(() => {
    setTheme((current) => {
      const next = current === "dark" ? "light" : "dark";
      window.localStorage.setItem("mv-command-theme", next);
      return next;
    });
  }, []);
  return [theme, toggle];
}

export default function CommandApp() {
  const [theme, toggleTheme] = useTheme();
  const [status, setStatus] = useState<CommandStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const location = useLocation();

  // An invitation link carries its token in the fragment (never sent to servers or logs); keep it
  // across sign-in in this tab only.
  useEffect(() => {
    if (location.pathname.endsWith("/command/accept") && window.location.hash.startsWith("#token=")) {
      window.sessionStorage.setItem(INVITE_KEY, decodeURIComponent(window.location.hash.slice(7)));
      window.history.replaceState(null, "", "/command");
    }
  }, [location.pathname]);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api<CommandStatus>("/command/auth/status"));
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  let body: ReactNode;
  if (error && !status) body = <GateCard title="Command Centre unavailable"><Notice tone="bad">{error}</Notice><button className="cc-btn" onClick={() => void refresh()}>Retry</button></GateCard>;
  else if (!status) body = <GateCard title="Medveris Command Centre"><p className="cc-muted" aria-live="polite">Checking your access…</p></GateCard>;
  else body = <Gate status={status} refresh={refresh} />;

  return <div className="cc" data-theme={theme}><ThemeCtx.Provider value={{ theme, toggleTheme }}>{body}</ThemeCtx.Provider></div>;
}

const ThemeCtx = createContext<{ theme: string; toggleTheme: () => void }>({ theme: "dark", toggleTheme: () => undefined });

function GateCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="cc-gate">
      <div className="cc-gate__card">
        <div className="cc-brand"><span className="cc-brand__mark" aria-hidden>M</span><span>Medveris Command Centre<small>Operations control plane</small></span></div>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

function Gate({ status, refresh }: { status: CommandStatus; refresh: () => Promise<void> }) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const signOutAll = async () => {
    await api("/command/auth/sign-out", { method: "POST" }).catch(() => undefined);
    await logout();
    navigate("/login", { replace: true });
  };
  if (!status.signedIn || !status.user) {
    return (
      <GateCard title="Sign in to the Command Centre">
        <p className="cc-muted">Use your existing Medveris identity. Access is granted separately to approved Medveris personnel; facility roles and subscriptions do not grant it.</p>
        <Link className="cc-btn cc-btn--primary" to="/login" state={{ from: "/command" }}>Sign in</Link>
        <p className="cc-small cc-muted">Already use Medveris, for example as a facility owner or staff member? Sign in with that same email and password. Command Centre access is added to your identity separately and never changes your facility account or its access.</p>
        <p className="cc-small cc-muted">No Medveris identity yet? <a href="https://medveris.online/login?role=patient&amp;mode=signup">Create a personal Medveris account</a>, verify your email and set up two-step verification, then return here to request access or accept your invitation.</p>
      </GateCard>
    );
  }
  const { user } = status;
  if (!user.emailVerified) {
    return <GateCard title="Verify your email"><p>Verify the email address on your Medveris account ({user.email}) before requesting Command Centre access.</p><Link className="cc-btn" to="/verify-email">Verify email</Link><button className="cc-btn cc-btn--ghost" onClick={() => void signOutAll()}>Sign out</button></GateCard>;
  }
  if (!user.mfaEnrolled) {
    return <GateCard title="Set up two-step verification"><p>The Command Centre requires an authenticator app on your account.</p><Link className="cc-btn cc-btn--primary" to="/mfa-setup">Set up two-step verification</Link><button className="cc-btn cc-btn--ghost" onClick={() => void signOutAll()}>Sign out</button></GateCard>;
  }
  if (!user.mfaVerified) {
    return <GateCard title="Two-step verification required"><p>This session was not verified with your authenticator. Sign in again and complete two-step verification.</p><button className="cc-btn cc-btn--primary" onClick={() => void signOutAll()}>Sign in again</button></GateCard>;
  }
  const invitation = window.sessionStorage.getItem(INVITE_KEY);
  const operator = status.operator;
  if (invitation && operator?.status !== "active") return <AcceptInvitation token={invitation} refresh={refresh} email={user.email} onSignOut={signOutAll} />;
  if (!operator || operator.status === "rejected") return <RequestAccess status={status} refresh={refresh} onSignOut={signOutAll} />;
  if (operator.status === "pending") {
    return (
      <GateCard title="Access request pending">
        <p>Your request for <strong>{roleName(operator.requestedRole ?? "")}</strong> access is awaiting approval by a Platform Administrator. You have no Command Centre privileges until it is approved.</p>
        <p className="cc-small cc-muted">Requested {new Date(operator.createdAt).toLocaleString()} as {user.email}.</p>
        <div className="cc-row"><button className="cc-btn" onClick={() => void refresh()}>Check again</button><button className="cc-btn cc-btn--ghost" onClick={() => void signOutAll()}>Sign out</button></div>
      </GateCard>
    );
  }
  if (operator.status === "suspended") {
    return <GateCard title="Operator account suspended"><Notice tone="bad">Your Command Centre access is suspended{operator.decisionNote ? `: ${operator.decisionNote}` : ""}. Contact a Platform Administrator.</Notice><button className="cc-btn cc-btn--ghost" onClick={() => void signOutAll()}>Sign out</button></GateCard>;
  }
  if (!status.session?.active) return <StepUp status={status} refresh={refresh} onSignOut={signOutAll} />;
  return (
    <CommandProvider status={status} refresh={refresh}>
      <Shell onSignOut={signOutAll} />
    </CommandProvider>
  );
}

function RequestAccess({ status, refresh, onSignOut }: { status: CommandStatus; refresh: () => Promise<void>; onSignOut: () => Promise<void> }) {
  const [role, setRole] = useState("observability_analyst");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await commandAction("/access-requests", { requestedRole: role, reason });
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <GateCard title="Request Command Centre access">
      <p className="cc-muted">Signed in as <strong>{status.user?.email}</strong>. Your Medveris identity is reused; access needs approval by a Platform Administrator and grants no facility permissions.</p>
      {status.operator?.status === "rejected" ? <Notice tone="warn">Your previous request was declined{status.operator.decisionNote ? `: ${status.operator.decisionNote}` : ""}. You can submit a new request.</Notice> : null}
      <form className="cc-stack" onSubmit={(event) => void submit(event)}>
        <label className="cc-label">Role requested
          <select className="cc-select" value={role} onChange={(event) => setRole(event.target.value)}>
            {COMMAND_BUILTIN_ROLES.filter((entry) => entry.key !== COMMAND_OWNER_ROLE).map((entry) => <option key={entry.key} value={entry.key}>{entry.name}</option>)}
          </select>
        </label>
        <p className="cc-small cc-muted">{COMMAND_BUILTIN_ROLES.find((entry) => entry.key === role)?.description}</p>
        <label className="cc-label">Why do you need access?
          <textarea className="cc-textarea" value={reason} onChange={(event) => setReason(event.target.value)} minLength={10} maxLength={500} required />
        </label>
        {error ? <Notice tone="bad">{error}</Notice> : null}
        <div className="cc-row">
          <button className="cc-btn cc-btn--primary" type="submit" disabled={busy || reason.trim().length < 10}>{busy ? "Submitting…" : "Submit request"}</button>
          <button className="cc-btn cc-btn--ghost" type="button" onClick={() => void onSignOut()}>Sign out</button>
        </div>
      </form>
    </GateCard>
  );
}

function AcceptInvitation({ token, refresh, email, onSignOut }: { token: string; refresh: () => Promise<void>; email: string; onSignOut: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await commandAction("/invitations/accept", { token });
      window.sessionStorage.removeItem(INVITE_KEY);
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <GateCard title="Accept your Command Centre invitation">
      <p>You were invited to the Medveris Command Centre. The invitation must be addressed to <strong>{email}</strong>, the account you are signed in with.</p>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <div className="cc-row">
        <button className="cc-btn cc-btn--primary" disabled={busy} onClick={() => void accept()}>{busy ? "Accepting…" : "Accept invitation"}</button>
        {/* The invitation stays in this tab, so signing in as the invited email returns here to accept it. */}
        <button className="cc-btn cc-btn--ghost" onClick={() => void onSignOut()}>Use a different account</button>
        <button className="cc-btn cc-btn--ghost" onClick={() => { window.sessionStorage.removeItem(INVITE_KEY); void refresh(); }}>Discard</button>
      </div>
    </GateCard>
  );
}

function StepUp({ status, refresh, onSignOut }: { status: CommandStatus; refresh: () => Promise<void>; onSignOut: () => Promise<void> }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await commandAction("/auth/step-up", { code });
      await refresh();
    } catch (failure) {
      setError(errorMessage(failure));
      setCode("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <GateCard title="Open a Command Centre session">
      <p className="cc-muted">Signed in as <strong>{status.user?.email}</strong> ({(status.roles ?? []).map(roleName).join(", ") || "no roles"}). Enter a fresh code from your authenticator. Sessions last up to 8 hours and are separate from your Medveris session.</p>
      <form className="cc-stack" onSubmit={(event) => void submit(event)}>
        <label className="cc-label">Authenticator code
          <input className="cc-input cc-code-input" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} required autoFocus />
        </label>
        {error ? <Notice tone="bad">{error}</Notice> : null}
        <div className="cc-row">
          <button className="cc-btn cc-btn--primary" type="submit" disabled={busy || code.length !== 6}>{busy ? "Verifying…" : "Continue"}</button>
          <button className="cc-btn cc-btn--ghost" type="button" onClick={() => void onSignOut()}>Sign out</button>
        </div>
      </form>
    </GateCard>
  );
}

function Shell({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const { status, can, environment, environments, setEnvironment } = useCommand();
  const { theme, toggleTheme } = useContext(ThemeCtx);
  const navigate = useNavigate();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [snapshot, setSnapshot] = useState<any | null>(null);
  const streamUrl = can("observability.dashboard.read") ? "/api/v1/command/stream?span=1h" : null;
  const stream = useEventStream(streamUrl, { overview: (data) => setSnapshot(data) });
  const overview = useMemo<LiveOverview>(() => ({ snapshot, state: stream.state, lastEventAt: stream.lastEventAt }), [snapshot, stream.state, stream.lastEventAt]);
  useEffect(() => setNavOpen(false), [location.pathname]);
  const sections = COMMAND_SECTIONS.filter((section) => can(section.permission));
  const incidents = (snapshot?.incidents ?? []) as Array<{ severity: string }>;
  const critical = incidents.filter((incident) => incident.severity !== "info").length;
  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    const term = search.trim();
    const match = sections.find((section) => section.label.toLowerCase().includes(term.toLowerCase()));
    if (match && term.length >= 3 && !can("observability.logs.read")) navigate(match.path);
    else if (term && can("observability.logs.read")) navigate(`/command/live?tab=search&q=${encodeURIComponent(term)}`);
    else if (match) navigate(match.path);
  };
  return (
    <OverviewCtx.Provider value={overview}>
      <div className="cc-layout" data-nav-open={navOpen ? "true" : "false"}>
        <header className="cc-header">
          <button className="cc-btn cc-btn--ghost cc-btn--sm cc-menu-toggle" aria-expanded={navOpen} aria-controls="cc-nav" onClick={() => setNavOpen((open) => !open)}>Menu</button>
          <Link to="/command" className="cc-brand"><span className="cc-brand__mark" aria-hidden>M</span><span>Medveris Command Centre<small>{status.environment === "production" ? "Production control plane" : `${status.environment} control plane`}</small></span></Link>
          <form className="cc-header__search" role="search" onSubmit={onSearch}>
            <input className="cc-input" type="search" placeholder="Search logs, request IDs or sections…" aria-label="Global search" value={search} onChange={(event) => setSearch(event.target.value)} />
          </form>
          <span className="cc-header__spacer" />
          <div className="cc-header__group">
            <label className="cc-hide-sm"><span className="cc-small cc-muted" style={{ marginRight: 6 }}>Environment</span>
              <select className="cc-select" value={environment} onChange={(event) => setEnvironment(event.target.value as typeof environment)} aria-label="Environment">
                {environments.length > 1 ? <option value="all">All permitted</option> : null}
                {environments.map((env) => <option key={env} value={env}>{env}</option>)}
              </select>
            </label>
            <ConnectionIndicator state={stream.state} lastEventAt={stream.lastEventAt} enabled={Boolean(streamUrl)} />
            {can("observability.dashboard.read") ? (
              <Link to="/command/incidents" className="cc-btn cc-btn--ghost cc-btn--sm" aria-label={`Incidents and alerts: ${critical} open`}>
                Alerts {critical ? <span className="cc-badge">{critical}</span> : null}
              </Link>
            ) : null}
            <button className="cc-btn cc-btn--ghost cc-btn--sm" onClick={toggleTheme} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}>{theme === "dark" ? "Light" : "Dark"}</button>
            <details className="cc-hide-sm" style={{ position: "relative" }}>
              <summary className="cc-btn cc-btn--ghost cc-btn--sm" style={{ listStyle: "none" }}>{status.user?.displayName || status.user?.email}</summary>
              <div className="cc-panel" style={{ position: "absolute", right: 0, top: 40, width: 280, zIndex: 40 }}>
                <div className="cc-stack" style={{ gap: 6 }}>
                  <strong>{status.user?.email}</strong>
                  <span className="cc-small">{(status.roles ?? []).map(roleName).join(", ")}</span>
                  <span className="cc-row cc-small"><Status value={status.user?.mfaVerified ? "ok" : "warning"} label={status.user?.mfaVerified ? "MFA verified" : "MFA not verified"} /></span>
                  <span className="cc-small cc-muted">Command session expires {status.session?.expiresAt ? new Date(status.session.expiresAt).toLocaleTimeString() : "—"}</span>
                  <span className="cc-small cc-muted">Environments: {(status.operator?.environments ?? []).join(", ")}</span>
                </div>
              </div>
            </details>
            <button className="cc-btn cc-btn--sm" onClick={() => void onSignOut()}>Sign out</button>
          </div>
        </header>
        <nav className="cc-nav" id="cc-nav" aria-label="Command Centre">
          <ul>
            {sections.map((section) => (
              <li key={section.key}>
                <NavLink to={section.path} end={section.path === "/command"}>
                  <span>{section.label}</span>
                  {section.key === "incidents" && critical ? <span className="cc-badge">{critical}</span> : null}
                </NavLink>
              </li>
            ))}
          </ul>
          <div className="cc-nav__foot">
            <div>Signed in as {status.user?.email}</div>
            <div>Read-only telemetry. No deploy or rollback actions are available in this release.</div>
          </div>
        </nav>
        <main className="cc-main" id="cc-main">
          <Routes>
            <Route index element={<Guard permission="observability.dashboard.read"><OverviewPage /></Guard>} />
            <Route path="live" element={<Guard permission="observability.logs.read"><LivePage /></Guard>} />
            <Route path="workers" element={<Guard permission="workers.read"><WorkersPage /></Guard>} />
            <Route path="metrics" element={<Guard permission="observability.metrics.read"><MetricsPage /></Guard>} />
            <Route path="tracing" element={<Guard permission="observability.traces.read"><TracingPage /></Guard>} />
            <Route path="deployments" element={<Guard permission="workers.read"><DeploymentsPage /></Guard>} />
            <Route path="infrastructure" element={<Guard permission="infrastructure.read"><InfrastructurePage /></Guard>} />
            <Route path="security" element={<Guard permission="security.events.read"><SecurityPage /></Guard>} />
            <Route path="incidents" element={<Guard permission="observability.dashboard.read"><IncidentsPage /></Guard>} />
            <Route path="operators" element={<Guard permission="operators.read"><OperatorsPage /></Guard>} />
            <Route path="audit" element={<Guard permission="audit.logs.read"><AuditPage /></Guard>} />
            <Route path="configuration" element={<Guard permission="platform.settings.manage"><ConfigurationPage /></Guard>} />
            <Route path="accept" element={<Navigate to="/command" replace />} />
            <Route path="*" element={<FirstPermitted />} />
          </Routes>
        </main>
      </div>
    </OverviewCtx.Provider>
  );
}

function FirstPermitted() {
  const { can } = useCommand();
  const first = COMMAND_SECTIONS.find((section) => can(section.permission));
  return first ? <Navigate to={first.path} replace /> : <Notice tone="warn">Your roles grant no Command Centre sections. Ask a Platform Administrator to review your roles.</Notice>;
}

/** Presentation guard: the API enforces every permission independently. */
function Guard({ permission, children }: { permission: CommandPermission; children: ReactNode }) {
  const { can } = useCommand();
  if (can(permission)) return <>{children}</>;
  const first = COMMAND_SECTIONS.find((section) => can(section.permission));
  if (first && first.permission !== permission && window.location.pathname === "/command") return <Navigate to={first.path} replace />;
  return <Notice tone="warn">This section requires the <code>{permission}</code> permission. Ask a Platform Administrator if you need it.</Notice>;
}

function ConnectionIndicator({ state, lastEventAt, enabled }: { state: StreamState; lastEventAt: number | null; enabled: boolean }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((value) => value + 1), 10_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!enabled) return null;
  const ageSeconds = lastEventAt ? Math.round((Date.now() - lastEventAt) / 1000) : null;
  const shown = state === "connected" && ageSeconds !== null && ageSeconds > 45 ? "delayed" : state;
  const label = shown === "connected" ? "Live" : shown === "delayed" ? `Delayed (${ageSeconds}s)` : shown === "reconnecting" ? "Reconnecting" : shown === "connecting" ? "Connecting" : "Offline";
  return <span role="status" aria-live="polite" title={lastEventAt ? `Last update ${new Date(lastEventAt).toLocaleTimeString()}` : "No updates yet"}><Status value={shown === "connecting" ? "reconnecting" : shown} label={label} /></span>;
}
