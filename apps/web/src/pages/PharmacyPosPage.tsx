import { useState, type FormEvent } from "react";
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Notice, PageHeader, Select, Table, Tabs } from "@medveris/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDate, formatDateTime } from "../lib/format";
import { useAction } from "../lib/useAction";
import { useQuery } from "../lib/useQuery";
import { PatientIdentifier } from "../components/PatientIdentifier";
import { ALLERGY_CONFLICT_MESSAGE, AllergyConflictPanel, allergyConflictsOf, type AllergyConflict } from "../components/AllergyConflictPanel";
import { PosCheckout } from "../components/pos/PosCheckout";
import { PosHistory } from "../components/pos/PosHistory";
import { PosReports } from "../components/pos/PosReports";
import { facilityExperienceFor } from "../lib/nav";

interface PatientRow { id: string; publicId: string; patientNumber?: string | null; givenName: string; familyName: string; dateOfBirth: string | null; sex: string; localMrn: string | null }
interface PrescriptionItem { id: string; itemId: string; name: string; doseText: string; route: string; frequency: string; quantity: number; repeatsAllowed: number; repeatsUsed: number; dispensedQuantity: number; directions: string | null; prescriptionOnly: boolean }
interface Prescription {
  id: string; reference: string; status: string; issuedOn: string; expiresOn: string | null; notes: string | null; version: number;
  createdAt: string;
  patientId: string; publicId: string; patientNumber?: string | null; givenName: string; familyName: string; prescriberName: string; items: PrescriptionItem[] | null;
}

/** Mirrors the server-side POS role gates in apps/api/src/routes/pharmacy-pos.ts. */
export const PHARMACY_POS_ROLES = ["pharmacist", "finance", "facility_admin", "owner"] as const;
const PRESCRIBER_ROLES = ["clinician", "specialist_clinician", "facility_admin", "owner"];
const VOID_ROLES = ["pharmacist", "facility_admin", "owner"];
/** Mirror the server: who may change a price or give a discount, and who sees every operator's sales. */
const PRICE_OVERRIDE_ROLES = ["finance", "facility_admin", "owner"];
const SALES_REVIEW_ROLES = ["finance", "facility_admin", "owner", "auditor"];

function num(value: string): number {
  return Number(value) >= 0 && value !== "" ? Number(value) : 0;
}

export function PharmacyPosPage() {
  const { me } = useAuth();
  const roles = me?.activeTenant?.roles ?? [];
  const isDrugshop = facilityExperienceFor(me) === "drugshop";
  const canSell = roles.some((role) => (PHARMACY_POS_ROLES as readonly string[]).includes(role));
  const canReview = roles.some((role) => SALES_REVIEW_ROLES.includes(role));
  const canPrescribe = roles.some((role) => PRESCRIBER_ROLES.includes(role));
  const canVoid = roles.some((role) => VOID_ROLES.includes(role));
  const canManagePrices = roles.some((role) => PRICE_OVERRIDE_ROLES.includes(role));
  const showHistory = canSell || canReview;
  const tabOptions = [
    { value: "checkout", label: "Checkout", show: canSell },
    // A Drugshop does not dispense prescription-only medicines, so it has no prescription desk.
    { value: "prescriptions", label: "Prescriptions", show: !isDrugshop && (canPrescribe || canSell) },
    { value: "sales", label: isDrugshop ? "Drugshop Sales" : "Sales", show: showHistory },
    { value: "report", label: "Reports", show: showHistory },
  ].filter((tab) => tab.show).map(({ value, label }) => ({ value, label }));
  type Tab = "checkout" | "prescriptions" | "sales" | "report";
  const [tab, setTab] = useState<Tab>((tabOptions[0]?.value as Tab | undefined) ?? "checkout");

  return (
    <div className="mv-stack">
      <PageHeader
        eyebrow={isDrugshop ? "Drugshop" : "Pharmacy"}
        title={isDrugshop ? "Drugshop Point of Sale" : "Pharmacy point of sale"}
        description={isDrugshop
          ? "Choose the counter and price list, add products, take payment and issue the receipt. Stock leaves the earliest-expiring batch first, and expired batches are never sold."
          : "Prescriptions, retail checkout and daily sales for this workspace. Sales deduct FEFO stock exactly once, prescription products require a valid prescription, and expired lots are never sold."}
      />
      {tabOptions.length > 1 ? (
        <Tabs label={isDrugshop ? "Drugshop POS sections" : "Point-of-sale sections"} value={tab} onChange={setTab} options={tabOptions as never} />
      ) : null}
      {!tabOptions.length ? <EmptyState title="No point-of-sale access" description="Ask the shop owner for the operator or manager role." /> : null}
      {canSell && tab === "checkout" && me?.activeTenant ? (
        <PosCheckout tenantId={me.activeTenant.id} shopName={me.activeTenant.name} operatorName={me.user.displayName}
          isDrugshop={isDrugshop} canManagePrices={canManagePrices} />
      ) : null}
      {tab === "prescriptions" && !isDrugshop && (canPrescribe || canSell) ? <Prescriptions canSell={canSell} canPrescribe={canPrescribe} /> : null}
      {showHistory && tab === "sales" ? <PosHistory canVoid={canVoid} canReturn={canVoid} /> : null}
      {showHistory && tab === "report" ? <PosReports /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- prescriptions

function Prescriptions({ canSell, canPrescribe }: { canSell: boolean; canPrescribe: boolean }) {
  const [patientQuery, setPatientQuery] = useState("");
  const patients = useQuery<{ patients: PatientRow[] }>(canPrescribe && patientQuery.trim().length >= 2 ? `/pharmacy/pos/patients?q=${encodeURIComponent(patientQuery.trim())}` : null);
  const [patientId, setPatientId] = useState("");
  const [statusFilter, setStatusFilter] = useState("issued");
  const list = useQuery<{ prescriptions: Prescription[] }>(`/pharmacy/prescriptions?status=${statusFilter}${patientId ? `&patientId=${patientId}` : ""}`);
  const action = useAction();

  async function cancel(row: Prescription) {
    const reason = window.prompt("Why is this prescription cancelled? (at least 5 characters)");
    if (!reason || reason.trim().length < 5) return;
    await action.run(`cancel-${row.id}`, async () => {
      await api(`/pharmacy/prescriptions/${row.id}/cancel`, { method: "POST", body: { expectedVersion: row.version, reason: reason.trim() } });
      list.reload();
      return `Prescription ${row.reference} cancelled.`;
    });
  }

  return (
    <div className="mv-stack">
      {action.error ? <ErrorState message={action.error} /> : null}
      {action.message ? <Notice tone="success">{action.message}</Notice> : null}
      {canPrescribe ? <IssuePrescription patientId={patientId} setPatientId={setPatientId} patients={patients} onCreated={() => {
        setPatientQuery("");
        setPatientId("");
        list.reload();
      }} /> : null}
      <Card title="Prescriptions" description="Statuses follow issue, dispensing and cancellation. Dispensed lines show how much must still be supplied.">
        <div className="mv-form-grid">
          <Field label="Status" htmlFor="prescription-status">
            <Select id="prescription-status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="issued">Issued</option>
              <option value="partially-dispensed">Partially dispensed</option>
              <option value="dispensed">Dispensed</option>
              <option value="cancelled">Cancelled</option>
              <option value="all">All statuses</option>
            </Select>
          </Field>
          {patientId ? <span className="mv-small">Filtered to one patient. <Button size="sm" variant="ghost" onClick={() => { setPatientId(""); setPatientQuery(""); }}>Clear</Button></span> : null}
        </div>
        {list.loading ? <LoadingState /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : !list.data?.prescriptions.length ? <EmptyState title="No prescriptions" description={canPrescribe ? "Issue a prescription from a consultation, or below for a walk-in patient." : "Issued prescriptions will appear here for dispensing."} /> : (
          <div className="mv-stack">
            {list.data.prescriptions.map((row) => (
              <div key={row.id} className={`mv-note mv-note--${row.status}`}>
                <div className="mv-spread">
                  <div>
                    <strong>{row.reference}</strong> · {row.givenName} {row.familyName} <span className="mv-small mv-muted">{row.publicId}</span>
                    <div className="mv-small mv-muted">Issued {formatDate(row.issuedOn)}{row.expiresOn ? ` · expires ${formatDate(row.expiresOn)}` : ""} · by {row.prescriberName} · {formatDateTime(row.createdAt)}</div>
                  </div>
                  <div className="mv-row">
                    <Badge tone={row.status === "issued" ? "info" : row.status === "dispensed" ? "success" : row.status === "cancelled" ? "danger" : "warning"}>{row.status}</Badge>
                    {row.status === "issued" || row.status === "partially-dispensed" ? (canPrescribe || canSell ? <Button size="sm" variant="ghost" disabled={action.busy !== null} onClick={() => void cancel(row)}>Cancel</Button> : null) : null}
                  </div>
                </div>
                {row.items?.length ? (
                  <ul className="mv-small" style={{ margin: 0, paddingLeft: 18 }}>
                    {row.items.map((item) => (
                      <li key={item.id}>
                        {item.name} — {item.doseText}, {item.route}, {item.frequency}. Requested {item.quantity}{item.repeatsAllowed ? ` ×${item.repeatsAllowed + 1} with repeats` : ""}; dispensed {item.dispensedQuantity}.
                        {item.directions ? ` ${item.directions}` : ""}
                        {item.prescriptionOnly ? "" : " (OTC)"}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

function IssuePrescription({
  patientId, setPatientId, patients, onCreated,
}: {
  patientId: string; setPatientId: (value: string) => void;
  patients: ReturnType<typeof useQuery<{ patients: PatientRow[] }>>;
  onCreated: () => void;
}) {
  const [patientQuery, setPatientQuery] = useState("");
  const catalogue = useQuery<{ items: Array<{ id: string; itemCode: string; name: string; baseUnit: string; prescriptionOnly: boolean; strength: string | null; form: string | null }> }>("/inventory/items?status=active");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [items, setItems] = useState<Array<{ itemId: string; quantity: string; doseText: string; route: string; frequency: string; repeatsAllowed: string; directions: string }>>([]);
  const [conflicts, setConflicts] = useState<AllergyConflict[] | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const action = useAction();

  function setItem(index: number, patch: Partial<(typeof items)[number]>) {
    setItems(items.map((item, position) => (position === index ? { ...item, ...patch } : item)));
    if (patch.itemId !== undefined) { setConflicts(null); setOverrideReason(""); }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!patientId || !items.length) return;
    await action.run("issue", async () => {
      try {
      await api("/pharmacy/prescriptions", {
        method: "POST",
        body: {
          patientId,
          allergyOverrideReason: conflicts ? overrideReason : null,
          reference: `${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`,
          expiresOn: expiresOn || null,
          notes: notes || "",
          items: items.map((item) => ({
            itemId: item.itemId, quantity: num(item.quantity), doseText: item.doseText, route: item.route,
            frequency: item.frequency, repeatsAllowed: num(item.repeatsAllowed), directions: item.directions || "",
            prescriptionOnly: Boolean(catalogue.data?.items.find((entry) => entry.id === item.itemId)?.prescriptionOnly ?? true),
          })),
        },
      });
      } catch (cause) {
        const found = allergyConflictsOf(cause);
        if (!found) throw cause;
        setConflicts(found);
        throw new Error(ALLERGY_CONFLICT_MESSAGE);
      }
      setItems([]); setNotes(""); setExpiresOn(""); setReference(""); setConflicts(null); setOverrideReason("");
      onCreated();
      return "Prescription issued.";
    });
  }

  return (
    <Card title="Issue a prescription" description="Only a clinician, the owner or an administrator may issue. Products must belong to this workspace's catalogue.">
      <form className="mv-stack" onSubmit={create}>
        <div className="mv-form-grid">
          <Field label="Find patient" htmlFor="rx-patient" hint="Name, record number or public id (2+ characters).">
            <Input id="rx-patient" value={patientQuery} onChange={(event) => { setPatientQuery(event.target.value); setPatientId(""); setConflicts(null); setOverrideReason(""); }} />
          </Field>
          <Field label="Reference" htmlFor="rx-reference" hint="Left empty, a unique reference is generated.">
            <Input id="rx-reference" value={reference} onChange={(event) => setReference(event.target.value)} maxLength={80} placeholder="Enter reference number" />
          </Field>
          <Field label="Expires on" htmlFor="rx-expires" hint="Blank means the prescription is valid until dispensed.">
            <Input id="rx-expires" type="date" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} />
          </Field>
        </div>
        {patientQuery.trim().length >= 2 ? (patients.loading ? <LoadingState /> : patients.data?.patients.length ? (
          <Table head={["Patient", "PT ID", "Select"]} caption="Matching patients">
            {patients.data.patients.map((patient) => (
              <tr key={patient.id}>
                <td>{patient.givenName} {patient.familyName}</td>
                <td className="mv-small mv-muted"><PatientIdentifier patient={patient} /></td>
                <td><Button size="sm" variant={patient.id === patientId ? "secondary" : "ghost"} onClick={() => { setPatientId(patient.id); setConflicts(null); setOverrideReason(""); }}>{patient.id === patientId ? "Selected" : "Select"}</Button></td>
              </tr>
            ))}
          </Table>
        ) : <EmptyState title="No patient found" description="Register the patient first, or search another spelling." />) : null}

        {items.map((item, index) => {
          const product = catalogue.data?.items.find((entry) => entry.id === item.itemId);
          return (
            <div className="mv-form-grid" key={index}>
              <Field label="Product" htmlFor={`rx-item-${index}`}>
                <Select id={`rx-item-${index}`} value={item.itemId} onChange={(event) => setItem(index, { itemId: event.target.value })} required>
                  <option value="">Choose a product…</option>
                  {(catalogue.data?.items ?? []).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}{entry.strength ? ` ${entry.strength}` : ""}{entry.prescriptionOnly ? " (Rx)" : ""}</option>)}
                </Select>
              </Field>
              <Field label="Dose" htmlFor={`rx-dose-${index}`}><Input id={`rx-dose-${index}`} value={item.doseText} onChange={(event) => setItem(index, { doseText: event.target.value })} required placeholder="1 tablet" /></Field>
              <Field label="Route" htmlFor={`rx-route-${index}`}><Input id={`rx-route-${index}`} value={item.route} onChange={(event) => setItem(index, { route: event.target.value })} required placeholder="Enter the route" /></Field>
              <Field label="Frequency" htmlFor={`rx-freq-${index}`}><Input id={`rx-freq-${index}`} value={item.frequency} onChange={(event) => setItem(index, { frequency: event.target.value })} required placeholder="Enter the frequency" /></Field>
              <Field label="Quantity" htmlFor={`rx-qty-${index}`} hint={product ? `per ${product.baseUnit}? leave as dispensed unit` : undefined}><Input id={`rx-qty-${index}`} type="number" min="0" step="any" value={item.quantity} onChange={(event) => setItem(index, { quantity: event.target.value })} required /></Field>
              <Field label="Repeats" htmlFor={`rx-repeats-${index}`}><Input id={`rx-repeats-${index}`} type="number" min="0" max="24" step="1" value={item.repeatsAllowed} onChange={(event) => setItem(index, { repeatsAllowed: event.target.value })} /></Field>
              <Field label="Directions" htmlFor={`rx-directions-${index}`}><Input id={`rx-directions-${index}`} value={item.directions} onChange={(event) => setItem(index, { directions: event.target.value })} /></Field>
              <div>{items.length > 1 ? <Button type="button" size="sm" variant="ghost" onClick={() => setItems(items.filter((_, position) => position !== index))}>Remove</Button> : null}</div>
            </div>
          );
        })}

        <div className="mv-row">
          <Button type="button" size="sm" variant="secondary" onClick={() => setItems([...items, { itemId: "", quantity: "1", doseText: "", route: "oral", frequency: "", repeatsAllowed: "0", directions: "" }])}>Add product</Button>
          <Button type="submit" disabled={action.busy !== null || !patientId || !items.length || (conflicts !== null && overrideReason.trim().length < 10)}>{conflicts ? "Issue despite allergy" : "Issue prescription"}</Button>
        </div>
        {conflicts ? <AllergyConflictPanel id="rx-allergy-override" conflicts={conflicts} reason={overrideReason} onReasonChange={setOverrideReason} /> : null}
        <Field label="Notes for the dispenser" htmlFor="rx-notes"><Input id="rx-notes" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={2000} placeholder="Enter your notes" /></Field>
      </form>
    </Card>
  );
}
