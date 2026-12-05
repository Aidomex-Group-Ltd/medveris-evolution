import { Link, Navigate, useParams } from "react-router-dom";
import { Card, EmptyState, PageHeader, Table } from "@medveris/ui";
import { NavIcon } from "../components/NavIcon";
import { useAuth } from "../lib/auth";
import { NAV_AREAS, areaDestinationsFor, isNavAreaId, type NavAreaId } from "../lib/nav";
import { useQuery } from "../lib/useQuery";

const AREA_DESCRIPTIONS: Record<NavAreaId, string> = {
  home: "Your day at a glance.",
  patients: "Find, register and work with patients.",
  care: "Clinical care across outpatient, inpatient, theatre and programmes.",
  departments: "Department queues, diagnostics, pharmacy and stock.",
  finance: "Bills, payments, collections and price lists.",
  administration: "Staff, settings, governance and compliance.",
};

interface AgeingSummary {
  buckets: Record<string, Record<string, number>>;
}

/** Finance area composition: open balances by ageing bucket, for roles that may see them. */
function FinanceSummary() {
  const ageing = useQuery<AgeingSummary>("/finance/ageing");
  if (ageing.error || !ageing.data) return null;
  const currencies = Object.keys(ageing.data.buckets);
  if (!currencies.length) return null;
  const buckets = ["current", "1-30", "31-60", "61-90", "90+"];
  return (
    <Card title="Open balances by age">
      <Table head={["Currency", ...buckets]} caption="Unpaid balances grouped by days past due">
        {currencies.map((currency) => (
          <tr key={currency}>
            <td>{currency}</td>
            {buckets.map((bucket) => <td key={bucket}>{(ageing.data!.buckets[currency]?.[bucket] ?? 0).toLocaleString()}</td>)}
          </tr>
        ))}
      </Table>
    </Card>
  );
}

/**
 * One of the six primary areas (Phase 5, DEC-06 A). The area lists the existing destinations this
 * account may open; their URLs are unchanged, so every bookmark keeps working.
 */
export function NavAreaPage() {
  const { area = "" } = useParams();
  const { me } = useAuth();
  if (!isNavAreaId(area)) return <EmptyState title="Unknown area" description="Choose an area from the navigation." />;
  if (area === "home") return <Navigate to="/dashboard" replace />;
  const definition = NAV_AREAS.find((item) => item.id === area)!;
  const destinations = me ? areaDestinationsFor(me, area) : [];
  const financeRole = me?.activeTenant?.roles.some((role) => role === "finance" || role === "facility_admin") ?? false;

  return (
    <div className="mv-stack">
      <PageHeader eyebrow="Area" title={definition.label} description={AREA_DESCRIPTIONS[area]} />
      {area === "finance" && financeRole ? <FinanceSummary /> : null}
      {destinations.length ? (
        <nav aria-label={`${definition.label} destinations`}>
          <ul className="mv-area-grid" style={{ listStyle: "none", padding: 0, display: "grid", gap: "0.75rem", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 16rem), 1fr))" }}>
            {destinations.map((item) => (
              <li key={item.id}>
                <Link to={item.to} className="mv-card" style={{ display: "flex", gap: "0.75rem", alignItems: "flex-start", textDecoration: "none", color: "inherit", padding: "1rem" }}>
                  <NavIcon name={item.icon} size={20} />
                  <span>
                    <strong>{item.label}</strong>
                    {item.description ? <span className="mv-small mv-muted" style={{ display: "block" }}>{item.description}</span> : null}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : (
        <EmptyState title="Nothing here for your role" description="This area has no destinations your role can open." />
      )}
    </div>
  );
}
