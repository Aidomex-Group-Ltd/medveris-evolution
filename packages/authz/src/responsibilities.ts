/**
 * Descriptive responsibility catalog. This metadata is not an authorization source.
 */
export const RESPONSIBILITY_CATALOG_VERSION = 1 as const;

export const RESPONSIBILITY_CODES = [
  "front_desk",
  "nursing",
  "midwifery",
  "clinical_care",
  "specialist_care",
  "diagnostics_lab",
  "diagnostics_imaging",
  "radiology_reporting",
  "pharmacy_dispense",
  "pharmacy_retail",
  "theatre",
  "ward_management",
  "finance_cashier",
  "finance_admin",
  "records",
  "facility_operations",
  "facility_governance",
  "workforce_admin",
  "inventory_operate",
  "content_manage",
  "privacy_review",
  "public_health",
  "platform_support",
] as const;

export type ResponsibilityCode = (typeof RESPONSIBILITY_CODES)[number];

export interface ResponsibilityDefinition {
  code: ResponsibilityCode;
  name: string;
  description: string;
  clinical: boolean;
  scoped: boolean;
}

export const RESPONSIBILITIES: Readonly<Record<ResponsibilityCode, ResponsibilityDefinition>> = Object.freeze({
  front_desk: {
    code: "front_desk",
    name: "Front desk",
    description: "Patient registration, appointments, and reception queues",
    clinical: false,
    scoped: false,
  },
  nursing: {
    code: "nursing",
    name: "Nursing",
    description: "Nursing observations, triage support, and ward care",
    clinical: true,
    scoped: true,
  },
  midwifery: {
    code: "midwifery",
    name: "Midwifery",
    description: "Maternity and midwifery care",
    clinical: true,
    scoped: true,
  },
  clinical_care: {
    code: "clinical_care",
    name: "Clinical care",
    description: "General clinical encounters, notes, and orders",
    clinical: true,
    scoped: false,
  },
  specialist_care: {
    code: "specialist_care",
    name: "Specialist care",
    description: "Specialist clinical practice",
    clinical: true,
    scoped: false,
  },
  diagnostics_lab: {
    code: "diagnostics_lab",
    name: "Laboratory",
    description: "Laboratory request processing and results",
    clinical: true,
    scoped: true,
  },
  diagnostics_imaging: {
    code: "diagnostics_imaging",
    name: "Imaging operations",
    description: "Imaging study registration and image access",
    clinical: true,
    scoped: true,
  },
  radiology_reporting: {
    code: "radiology_reporting",
    name: "Radiology reporting",
    description: "Radiology report drafting and signing",
    clinical: true,
    scoped: true,
  },
  pharmacy_dispense: {
    code: "pharmacy_dispense",
    name: "Pharmacy dispensing",
    description: "Prescription dispensing and medication administration support",
    clinical: true,
    scoped: true,
  },
  pharmacy_retail: {
    code: "pharmacy_retail",
    name: "Pharmacy retail",
    description: "Pharmacy point-of-sale operations",
    clinical: false,
    scoped: true,
  },
  theatre: {
    code: "theatre",
    name: "Theatre",
    description: "Theatre and procedure department operations",
    clinical: true,
    scoped: true,
  },
  ward_management: {
    code: "ward_management",
    name: "Ward management",
    description: "Ward assignment and inpatient coordination",
    clinical: true,
    scoped: true,
  },
  finance_cashier: {
    code: "finance_cashier",
    name: "Cashier",
    description: "Record payments and issue receipts",
    clinical: false,
    scoped: false,
  },
  finance_admin: {
    code: "finance_admin",
    name: "Finance administration",
    description: "Catalog, invoices, and financial administration",
    clinical: false,
    scoped: false,
  },
  records: {
    code: "records",
    name: "Health records",
    description: "Medical records and documentation workflows",
    clinical: false,
    scoped: false,
  },
  facility_operations: {
    code: "facility_operations",
    name: "Facility operations",
    description: "Day-to-day facility administration",
    clinical: false,
    scoped: false,
  },
  facility_governance: {
    code: "facility_governance",
    name: "Facility governance",
    description: "Owner-level governance, separate from clinical authority",
    clinical: false,
    scoped: false,
  },
  workforce_admin: {
    code: "workforce_admin",
    name: "Workforce administration",
    description: "HR and onboarding administration",
    clinical: false,
    scoped: false,
  },
  inventory_operate: {
    code: "inventory_operate",
    name: "Inventory operations",
    description: "Stock and procurement operations",
    clinical: false,
    scoped: true,
  },
  content_manage: {
    code: "content_manage",
    name: "Content management",
    description: "Content governance workflows",
    clinical: false,
    scoped: false,
  },
  privacy_review: {
    code: "privacy_review",
    name: "Privacy review",
    description: "Privacy access reviews",
    clinical: false,
    scoped: false,
  },
  public_health: {
    code: "public_health",
    name: "Public health",
    description: "Public-health aggregate and disclosure workflows",
    clinical: false,
    scoped: false,
  },
  platform_support: {
    code: "platform_support",
    name: "Platform support",
    description: "Platform support access, separate from facility authority",
    clinical: false,
    scoped: false,
  },
});

export function isResponsibilityCode(value: string): value is ResponsibilityCode {
  return (RESPONSIBILITY_CODES as readonly string[]).includes(value);
}

export function assertResponsibilityCatalogIntegrity(): void {
  for (const code of RESPONSIBILITY_CODES) {
    const definition = RESPONSIBILITIES[code];
    if (!definition || definition.code !== code || !definition.name || !definition.description) {
      throw new Error(`Invalid responsibility catalog entry: ${code}`);
    }
  }
}
