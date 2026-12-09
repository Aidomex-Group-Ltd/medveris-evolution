import type { Role } from "./index.js";
import type { ResponsibilityCode } from "./responsibilities.js";

/**
 * Descriptive shadow taxonomy only. Candidates do not assign permissions or alter role behavior.
 * Compatibility exceptions identify role bundles that cannot yet be represented faithfully.
 */
export type LegacyRoleResponsibilityEntry =
  | {
      kind: "candidate";
      responsibilityCodes: readonly ResponsibilityCode[];
      reviewNote: string;
    }
  | {
      kind: "compatibility_exception";
      reason: string;
    };

export const LEGACY_ROLE_RESPONSIBILITY_MAP: Readonly<Record<Role, LegacyRoleResponsibilityEntry>> = Object.freeze({
  patient: {
    kind: "compatibility_exception",
    reason: "Patient self-service is a distinct actor model, not a staff responsibility.",
  },
  proxy: {
    kind: "compatibility_exception",
    reason: "Patient proxy authority depends on patient-specific delegation and is not a staff responsibility.",
  },
  receptionist: {
    kind: "candidate",
    responsibilityCodes: ["front_desk"],
    reviewNote: "Patient registration and reception functions; verify exact permission partitioning separately.",
  },
  nurse: {
    kind: "candidate",
    responsibilityCodes: ["nursing"],
    reviewNote: "Nursing duties are represented descriptively; implied permissions remain in the legacy bundle.",
  },
  midwife: {
    kind: "candidate",
    responsibilityCodes: ["nursing", "midwifery"],
    reviewNote: "Includes the legacy implied nurse role; this is not a permission composition.",
  },
  clinician: {
    kind: "candidate",
    responsibilityCodes: ["clinical_care"],
    reviewNote: "Clinical duties are represented descriptively; signing and specialty privileges need separate review.",
  },
  medical_director: {
    kind: "candidate",
    responsibilityCodes: ["clinical_care"],
    reviewNote: "Includes the legacy implied clinician role; governance review permissions are added explicitly.",
  },
  specialist_clinician: {
    kind: "candidate",
    responsibilityCodes: ["clinical_care", "specialist_care"],
    reviewNote: "Specialist duties are represented descriptively; clinical privilege checks remain independent.",
  },
  diagnostic_practitioner: {
    kind: "compatibility_exception",
    reason: "The legacy bundle does not yet distinguish laboratory, imaging, and reporting responsibilities.",
  },
  department_lead: {
    kind: "compatibility_exception",
    reason: "Combines clinical permissions with care-team and role-grant request functions.",
  },
  facility_admin: {
    kind: "compatibility_exception",
    reason: "Broad administrative bundle needs explicit separation-of-duties and responsibility review.",
  },
  finance: {
    kind: "compatibility_exception",
    reason: "Cashier, billing, and finance-administration permissions need approved separation.",
  },
  auditor: {
    kind: "compatibility_exception",
    reason: "Cross-domain audit and emergency-revocation permissions are not represented by one catalog entry.",
  },
  credential_reviewer: {
    kind: "compatibility_exception",
    reason: "Independent credential review is not yet a catalog responsibility.",
  },
  pharmacist: {
    kind: "compatibility_exception",
    reason: "Dispensing, pharmacy operations, inventory, and procurement permissions require partitioning.",
  },
  laboratory: {
    kind: "candidate",
    responsibilityCodes: ["diagnostics_lab"],
    reviewNote: "Laboratory duties are represented descriptively; validation and report-signing authority remain distinct.",
  },
  radiology: {
    kind: "candidate",
    responsibilityCodes: ["diagnostics_imaging"],
    reviewNote: "Imaging operations are represented descriptively; no permission bundle is assigned.",
  },
  radiographer: {
    kind: "candidate",
    responsibilityCodes: ["diagnostics_imaging"],
    reviewNote: "Includes the legacy implied radiology role; reporting/signing distinctions remain separate.",
  },
  radiologist: {
    kind: "candidate",
    responsibilityCodes: ["diagnostics_imaging", "radiology_reporting"],
    reviewNote: "Includes the legacy implied radiology role; report signing remains a distinct legacy permission.",
  },
  lab_validator: {
    kind: "candidate",
    responsibilityCodes: ["diagnostics_lab"],
    reviewNote: "Includes the legacy implied laboratory role; result validation is not granted by this metadata.",
  },
  ward_manager: {
    kind: "compatibility_exception",
    reason: "Combines nursing, ward management, inventory, procurement, and facility-operation permissions.",
  },
  privacy_officer: {
    kind: "candidate",
    responsibilityCodes: ["privacy_review"],
    reviewNote: "Privacy review duties are represented descriptively; audit and care-team access remain legacy permissions.",
  },
  public_health: {
    kind: "compatibility_exception",
    reason: "Combines public-health duties with broad interoperability and integration permissions.",
  },
  hr: {
    kind: "candidate",
    responsibilityCodes: ["workforce_admin"],
    reviewNote: "Workforce duties are represented descriptively; onboarding and organization permissions remain legacy.",
  },
  records: {
    kind: "candidate",
    responsibilityCodes: ["records", "front_desk"],
    reviewNote: "Includes registration and records workflows; exact permission partitioning remains unreviewed.",
  },
  theatre: {
    kind: "candidate",
    responsibilityCodes: ["theatre"],
    reviewNote: "Theatre duties are represented descriptively; inventory and worklist permissions remain legacy.",
  },
  housekeeping: {
    kind: "compatibility_exception",
    reason: "Housekeeping is not yet represented by a catalog responsibility.",
  },
  porter: {
    kind: "compatibility_exception",
    reason: "Portering is not yet represented by a catalog responsibility.",
  },
  mortuary: {
    kind: "compatibility_exception",
    reason: "Mortuary operations are not yet represented by a catalog responsibility.",
  },
  cssd: {
    kind: "compatibility_exception",
    reason: "Sterile-services operations are not yet represented by a catalog responsibility.",
  },
  biomedical: {
    kind: "compatibility_exception",
    reason: "Biomedical-device operations are not yet represented by a catalog responsibility.",
  },
  quality: {
    kind: "compatibility_exception",
    reason: "Quality, operational, content, and audit permissions require separate responsibility review.",
  },
  it_admin: {
    kind: "compatibility_exception",
    reason: "Platform operations and interoperability administration need distinct authority boundaries.",
  },
  research: {
    kind: "compatibility_exception",
    reason: "Research authority and public-health aggregate access are not equivalent responsibilities.",
  },
  content_editor: {
    kind: "candidate",
    responsibilityCodes: ["content_manage"],
    reviewNote: "Content and directory/promotion functions still require permission-level partitioning.",
  },
  content_reviewer: {
    kind: "candidate",
    responsibilityCodes: ["content_manage"],
    reviewNote: "Review and publishing duties remain distinct and require separation-of-duties controls.",
  },
  opportunity_moderator: {
    kind: "candidate",
    responsibilityCodes: ["content_manage"],
    reviewNote: "Opportunity moderation is represented descriptively; no content permissions are assigned.",
  },
  owner: {
    kind: "compatibility_exception",
    reason: "Owner inherits facility administration; ownership protections and administrative powers need separation.",
  },
  department_admin: {
    kind: "compatibility_exception",
    reason: "Department scope and membership, inventory, and procurement authority need scope-aware modeling.",
  },
  unit_lead: {
    kind: "compatibility_exception",
    reason: "Unit scope and inventory/procurement authority need scope-aware modeling.",
  },
  staff: {
    kind: "compatibility_exception",
    reason: "Generic staff access has no approved responsibility mapping.",
  },
  report_viewer: {
    kind: "compatibility_exception",
    reason: "Read-only reporting access spans domains and needs an explicit reporting responsibility.",
  },
  global_system_administrator: {
    kind: "compatibility_exception",
    reason: "Workspace catalogue permissions and platform-operator authority must remain distinct.",
  },
  global_price_manager: {
    kind: "compatibility_exception",
    reason: "Global price administration is not represented by the facility finance responsibilities.",
  },
  country_price_administrator: {
    kind: "compatibility_exception",
    reason: "Country-level price administration is not represented by the current catalog.",
  },
  facility_view_only: {
    kind: "compatibility_exception",
    reason: "Read-only facility access spans domains and needs an explicit view-only responsibility.",
  },
  facility_finance_manager: {
    kind: "compatibility_exception",
    reason: "Finance oversight and audit access need a reviewed responsibility and separation boundary.",
  },
  billing_officer: {
    kind: "compatibility_exception",
    reason: "Billing read access is distinct from cashier and finance-administration duties.",
  },
});

export function assertLegacyRoleResponsibilityCoverage(): void {
  for (const [role, entry] of Object.entries(LEGACY_ROLE_RESPONSIBILITY_MAP)) {
    if (entry.kind === "candidate" && entry.responsibilityCodes.length === 0) {
      throw new Error(`Legacy role has an empty responsibility candidate: ${role}`);
    }
    if (entry.kind === "compatibility_exception" && !entry.reason.trim()) {
      throw new Error(`Legacy role has an undocumented compatibility exception: ${role}`);
    }
  }
}
