import { lazy, Suspense, type ComponentType } from "react";
import { Link, Navigate, Route, Routes, useLocation, useSearchParams } from "react-router-dom";
import { EmptyState, LoadingState, PageHeader } from "@medveris/ui";
import { AppShell } from "./components/AppShell";
import { RootGate } from "./pages/landing/RootGate";
import { PageErrorBoundary } from "./components/PageErrorBoundary";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { PackageGate } from "./components/PackageGate";
import { AuthComposition } from "./features/auth/AuthComposition";
import { CASHIER_ROLES, INVENTORY_ROLES, PROCUREMENT_ROLES, VISIT_ROLES } from "./lib/roles";
import { useAuth } from "./lib/auth";
import { facilityExperienceFor } from "./lib/nav";

function lazyPage<K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K): ComponentType {
  const Page = lazy(async () => {
    const component: ComponentType = (await load())[name];
    return { default: component };
  });
  return function LazyPage() {
    const { pathname } = useLocation();
    return (
      <PageErrorBoundary key={pathname}>
        <Suspense fallback={<LoadingState label="Loading workspace" variant="page" />}>
          <Page />
        </Suspense>
      </PageErrorBoundary>
    );
  };
}

const CommandApp = lazy(() => import("./command/CommandApp"));
const ForgotPasswordPage = lazyPage(() => import("./pages/ForgotPasswordPage"), "ForgotPasswordPage");
const ResetPasswordPage = lazyPage(() => import("./pages/ResetPasswordPage"), "ResetPasswordPage");
const VerifyEmailPage = lazyPage(() => import("./pages/VerifyEmailPage"), "VerifyEmailPage");
const MfaSetupPage = lazyPage(() => import("./pages/MfaSetupPage"), "MfaSetupPage");
const DashboardPage = lazyPage(() => import("./pages/DashboardPage"), "DashboardPage");
const PatientsPage = lazyPage(() => import("./pages/PatientsPage"), "PatientsPage");
const QueuesPage = lazyPage(() => import("./pages/QueuesPage"), "QueuesPage");
const WorklistPage = lazyPage(() => import("./pages/WorklistPage"), "WorklistPage");
const EncounterPage = lazyPage(() => import("./pages/EncounterPage"), "EncounterPage");
const PatientPortalPage = lazyPage(() => import("./pages/PatientPortalPage"), "PatientPortalPage");
const ConsentPage = lazyPage(() => import("./pages/ConsentPage"), "ConsentPage");
const AccessHistoryPage = lazyPage(() => import("./pages/AccessHistoryPage"), "AccessHistoryPage");
const ExchangePage = lazyPage(() => import("./pages/ExchangePage"), "ExchangePage");
const CredentialsPage = lazyPage(() => import("./pages/CredentialsPage"), "CredentialsPage");
const AdminPage = lazyPage(() => import("./pages/AdminPage"), "AdminPage");
const PlatformIntegrationsPage = lazyPage(() => import("./pages/PlatformIntegrationsPage"), "PlatformIntegrationsPage");
const SupportCenterPage = lazyPage(() => import("./pages/SupportCenterPage"), "SupportCenterPage");
const ReviewerPage = lazyPage(() => import("./pages/ReviewerPage"), "ReviewerPage");
const SecurityPage = lazyPage(() => import("./pages/SecurityPage"), "SecurityPage");
const NotificationsPage = lazyPage(() => import("./pages/NotificationsPage"), "NotificationsPage");
const WardsPage = lazyPage(() => import("./pages/WardsPage"), "WardsPage");
const NursingCensusPage = lazyPage(() => import("./pages/NursingCensusPage"), "NursingCensusPage");
const TheatrePage = lazyPage(() => import("./pages/TheatrePage"), "TheatrePage");
const TheatreCasePage = lazyPage(() => import("./pages/TheatreCasePage"), "TheatreCasePage");
const AdmissionDetailPage = lazyPage(() => import("./pages/AdmissionDetailPage"), "AdmissionDetailPage");
const DiagnosticsPage = lazyPage(() => import("./pages/DiagnosticsPage"), "DiagnosticsPage");
const ReportsPage = lazyPage(() => import("./pages/ReportsPage"), "ReportsPage");
const PatientMergesPage = lazyPage(() => import("./pages/PatientMergesPage"), "PatientMergesPage");
const RadiologyPage = lazyPage(() => import("./pages/RadiologyPage"), "RadiologyPage");
const RadiologyReportPage = lazyPage(() => import("./pages/RadiologyReportPage"), "RadiologyReportPage");
const OrderDetailPage = lazyPage(() => import("./pages/OrderDetailPage"), "OrderDetailPage");
const PharmacyPage = lazyPage(() => import("./pages/PharmacyPage"), "PharmacyPage");
const PharmacyPosPage = lazyPage(() => import("./pages/PharmacyPosPage"), "PharmacyPosPage");
const FinancePage = lazyPage(() => import("./pages/FinancePage"), "FinancePage");
const InvoiceDetailPage = lazyPage(() => import("./pages/InvoiceDetailPage"), "InvoiceDetailPage");
const ProgrammesPage = lazyPage(() => import("./pages/ProgrammesPage"), "ProgrammesPage");
const PublicHealthPage = lazyPage(() => import("./pages/PublicHealthPage"), "PublicHealthPage");
const TelehealthPage = lazyPage(() => import("./pages/TelehealthPage"), "TelehealthPage");
const DevicesPage = lazyPage(() => import("./pages/DevicesPage"), "DevicesPage");
const AIPage = lazyPage(() => import("./pages/AIPage"), "AIPage");
const AIChatPage = lazyPage(() => import("./pages/AIChatPage"), "AIChatPage");
const EmergencyPage = lazyPage(() => import("./pages/EmergencyPage"), "EmergencyPage");
const EmergencyCasePage = lazyPage(() => import("./pages/EmergencyCasePage"), "EmergencyCasePage");
const EmergencyAccessReviewPage = lazyPage(() => import("./pages/EmergencyAccessReviewPage"), "EmergencyAccessReviewPage");
const CareCoordinationPage = lazyPage(() => import("./pages/CareCoordinationPage"), "CareCoordinationPage");
const AppointmentsPage = lazyPage(() => import("./pages/AppointmentsPage"), "AppointmentsPage");
const WorkforcePage = lazyPage(() => import("./pages/WorkforcePage"), "WorkforcePage");
const ClinicalGovernancePage = lazyPage(() => import("./pages/ClinicalGovernancePage"), "ClinicalGovernancePage");
const ConsentCentrePage = lazyPage(() => import("./pages/ConsentCentrePage"), "ConsentCentrePage");
const ProceduresPage = lazyPage(() => import("./pages/ProceduresPage"), "ProceduresPage");
const OfflinePage = lazyPage(() => import("./pages/OfflinePage"), "OfflinePage");
const PayrollPage = lazyPage(() => import("./pages/PayrollPage"), "PayrollPage");
const DocumentsPage = lazyPage(() => import("./pages/DocumentsPage"), "DocumentsPage");
const MaternityPage = lazyPage(() => import("./pages/MaternityPage"), "MaternityPage");
const OperationsPage = lazyPage(() => import("./pages/OperationsPage"), "OperationsPage");
const InventoryPage = lazyPage(() => import("./pages/InventoryPage"), "InventoryPage");
const ContentPage = lazyPage(() => import("./pages/ContentPage"), "ContentPage");
const DirectoryPage = lazyPage(() => import("./pages/DirectoryPage"), "DirectoryPage");
const DirectoryDetailPage = lazyPage(() => import("./pages/DirectoryDetailPage"), "DirectoryDetailPage");
const ProviderDirectoryPage = lazyPage(() => import("./pages/ProviderDirectoryPage"), "ProviderDirectoryPage");
const PromotionsPage = lazyPage(() => import("./pages/PromotionsPage"), "PromotionsPage");
const DirectoryGovernancePage = lazyPage(() => import("./pages/DirectoryGovernancePage"), "DirectoryGovernancePage");
const OnboardingPage = lazyPage(() => import("./pages/OnboardingPage"), "OnboardingPage");
const OnboardingWorkflowPage = lazyPage(() => import("./pages/OnboardingWorkflowPage"), "OnboardingWorkflowPage");
const CatalogueEditorPage = lazyPage(() => import("./pages/CatalogueEditorPage"), "CatalogueEditorPage");
const GlobalCataloguePage = lazyPage(() => import("./pages/GlobalCataloguePage"), "GlobalCataloguePage");
const PriceListManagerPage = lazyPage(() => import("./pages/PriceListManagerPage"), "PriceListManagerPage");
const DrugshopDashboardPage = lazyPage(() => import("./pages/DrugshopDashboardPage"), "DrugshopDashboardPage");
const CaregiversPage = lazyPage(() => import("./pages/CaregiversPage"), "CaregiversPage");
const InvitationPage = lazyPage(() => import("./pages/InvitationPage"), "InvitationPage");
const FacilityStaffPage = lazyPage(() => import("./pages/FacilityStaffPage"), "FacilityStaffPage");
const WorkspacePage = lazyPage(() => import("./pages/WorkspacePage"), "WorkspacePage");
const OrganizationsPage = lazyPage(() => import("./pages/OrganizationsPage"), "OrganizationsPage");
const ProcurementPage = lazyPage(() => import("./pages/ProcurementPage"), "ProcurementPage");
const EhmisPage = lazyPage(() => import("./pages/EhmisPage"), "EhmisPage");
const VisitsPage = lazyPage(() => import("./pages/VisitsPage"), "VisitsPage");
const WorkQueuePage = lazyPage(() => import("./pages/WorkQueuePage"), "WorkQueuePage");
const PatientWorkspacePage = lazyPage(() => import("./pages/PatientWorkspacePage"), "PatientWorkspacePage");
const PatientDiscoverPage = lazyPage(() => import("./pages/PatientWorkspacePage"), "PatientDiscoverPage");
const NavAreaPage = lazyPage(() => import("./pages/NavAreaPage"), "NavAreaPage");
const PointOfSalePage = lazyPage(() => import("./pages/PointOfSalePage"), "PointOfSalePage");
const PriceListPage = lazyPage(() => import("./pages/PriceListPage"), "PriceListPage");
const FacilityPriceBookPage = lazyPage(() => import("./pages/FacilityPriceBookPage"), "FacilityPriceBookPage");
const PriceBookPosPage = lazyPage(() => import("./pages/PriceBookPosPage"), "PriceBookPosPage");
const ReceiptPage = lazyPage(() => import("./pages/ReceiptPage"), "ReceiptPage");
const AboutPage = lazyPage(() => import("./pages/AboutPage"), "AboutPage");
const PricingPage = lazyPage(() => import("./pages/PricingPage"), "PricingPage");
const HelpSupportPage = lazyPage(() => import("./pages/HelpSupportPage"), "HelpSupportPage");
const ContactsPage = lazyPage(() => import("./pages/ContactsPage"), "ContactsPage");
const TermsPage = lazyPage(() => import("./pages/LegalPage"), "TermsPage");
const PrivacyPage = lazyPage(() => import("./pages/LegalPage"), "PrivacyPage");
const SubscriptionPage = lazyPage(() => import("./pages/SubscriptionPage"), "SubscriptionPage");
const PlatformBillingPage = lazyPage(() => import("./pages/PlatformBillingPage"), "PlatformBillingPage");
const PlatformObservabilityPage = lazyPage(() => import("./pages/PlatformObservabilityPage"), "PlatformObservabilityPage");

function RegisterRedirect() {
  const location = useLocation();
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  const type = next.get("type");
  const mode = next.get("mode");
  const role = type === "facility" || next.get("as") === "staff" ? "provider" : "patient";
  next.set("role", role);
  next.set("mode", mode === "signin" ? "signin" : "signup");
  next.delete("type");
  next.delete("as");
  return <Navigate to={`/login?${next.toString()}`} replace state={location.state} />;
}

/** A Drugshop lands on its own dashboard; every other facility keeps the existing overview. */
function DashboardEntry() {
  const { me } = useAuth();
  return facilityExperienceFor(me) === "drugshop" ? <Navigate to="/drugshop" replace /> : <DashboardPage />;
}

function NotFoundPage() {
  return (
    <div className="mv-stack">
      <PageHeader title="Not found" description="The requested workspace does not exist or is not available in this release." />
      <EmptyState title="Check the address" description="Use the navigation to return to an available workspace." action={<Link to="/dashboard">Return to overview</Link>} />
    </div>
  );
}

/** The Command Centre runs on its own hostname in production; the public site redirects there. */
function CommandEntry() {
  const host = window.location.hostname.toLowerCase();
  if (host === "medveris.online" || host === "www.medveris.online") {
    window.location.replace(`https://observability.medveris.online${window.location.pathname}${window.location.hash}`);
    return null;
  }
  return <Suspense fallback={null}><CommandApp /></Suspense>;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<AuthComposition />} />
      <Route path="/auth" element={<Navigate to="/login" replace />} />
      {/* Public information pages; they never open a workspace. */}
      <Route path="/about" element={<AboutPage />} />
      <Route path="/pricing" element={<PricingPage />} />
      <Route path="/help" element={<HelpSupportPage />} />
      <Route path="/contacts" element={<ContactsPage />} />
      <Route path="/terms" element={<TermsPage />} />
      <Route path="/privacy" element={<PrivacyPage />} />
      <Route path="/register" element={<RegisterRedirect />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verify-email" element={<VerifyEmailPage />} />
      <Route path="/mfa-setup" element={<MfaSetupPage />} />
      {/* The emailed invitation link. Public: it never opens a workspace by itself. */}
      <Route path="/accept-invitation" element={<InvitationPage />} />
      <Route path="/facility-staff" element={<FacilityStaffPage />} />
      <Route path="/directory" element={<DirectoryPage />} />
      <Route path="/directory/:publicId" element={<DirectoryDetailPage />} />
      {/* Medveris Command Centre: its own application on observability.medveris.online. */}
      <Route path="/command/*" element={<CommandEntry />} />
      <Route path="/" element={<RootGate />} />
      <Route element={<ProtectedRoute><AppShell /></ProtectedRoute>}>
        <Route path="dashboard" element={<DashboardEntry />} />
        <Route path="drugshop" element={<ProtectedRoute onlyExperience="drugshop"><DrugshopDashboardPage /></ProtectedRoute>} />
        <Route path="drugshop/price-lists" element={<ProtectedRoute onlyExperience="drugshop" roles={["finance", "facility_admin"]}><PriceListManagerPage /></ProtectedRoute>} />
        <Route path="patients" element={<ProtectedRoute roles={["receptionist", "nurse", "midwife", "clinician", "specialist_clinician", "facility_admin"]}><PatientsPage /></ProtectedRoute>} />
        <Route path="home" element={<Navigate to="/dashboard" replace />} />
        <Route path="areas/:area" element={<ProtectedRoute staff><NavAreaPage /></ProtectedRoute>} />
        <Route path="patients/discover" element={<ProtectedRoute staff><PatientDiscoverPage /></ProtectedRoute>} />
        <Route path="patients/:key/workspace" element={<ProtectedRoute staff><PatientWorkspacePage /></ProtectedRoute>} />
        <Route path="queues" element={<ProtectedRoute roles={["receptionist", "nurse", "clinician", "facility_admin"]}><QueuesPage /></ProtectedRoute>} />
        <Route path="appointments" element={<ProtectedRoute roles={["receptionist", "nurse", "clinician", "facility_admin"]}><AppointmentsPage /></ProtectedRoute>} />
        <Route path="worklist" element={<ProtectedRoute roles={["nurse", "clinician"]}><WorklistPage /></ProtectedRoute>} />
        <Route path="care" element={<ProtectedRoute roles={["nurse", "clinician"]}><CareCoordinationPage /></ProtectedRoute>} />
        <Route path="emergency" element={<ProtectedRoute roles={["nurse", "clinician"]}><EmergencyPage /></ProtectedRoute>} />
        <Route path="emergency/:id" element={<ProtectedRoute roles={["nurse", "clinician"]}><EmergencyCasePage /></ProtectedRoute>} />
        <Route path="emergency-access-review" element={<ProtectedRoute roles={["facility_admin", "auditor"]}><EmergencyAccessReviewPage /></ProtectedRoute>} />
        <Route path="encounters/:id" element={<ProtectedRoute roles={["nurse", "clinician", "receptionist", "facility_admin"]}><EncounterPage /></ProtectedRoute>} />
        <Route path="exchange" element={<ProtectedRoute roles={["nurse", "clinician"]}><ExchangePage /></ProtectedRoute>} />
        <Route path="wards" element={<ProtectedRoute roles={["nurse", "clinician", "ward_manager", "facility_admin"]}><WardsPage /></ProtectedRoute>} />
        <Route path="nursing" element={<ProtectedRoute roles={["nurse", "clinician", "ward_manager"]}><NursingCensusPage /></ProtectedRoute>} />
        <Route path="wards/admissions/:id" element={<ProtectedRoute roles={["nurse", "clinician", "ward_manager"]}><AdmissionDetailPage /></ProtectedRoute>} />
        <Route path="maternity" element={<ProtectedRoute roles={["nurse", "clinician", "facility_admin"]}><MaternityPage /></ProtectedRoute>} />
        <Route path="operations" element={<ProtectedRoute roles={["nurse", "clinician", "facility_admin", "housekeeping", "porter", "mortuary", "cssd", "biomedical", "auditor"]}><PackageGate entitlement="hospital-workflows" feature="Hospital operations"><OperationsPage /></PackageGate></ProtectedRoute>} />
        <Route path="inventory" element={<ProtectedRoute roles={INVENTORY_ROLES}><InventoryPage /></ProtectedRoute>} />
        <Route path="procurement" element={<ProtectedRoute roles={PROCUREMENT_ROLES}><ProcurementPage /></ProtectedRoute>} />
        <Route path="workspace" element={<ProtectedRoute staff><WorkspacePage /></ProtectedRoute>} />
        <Route path="organizations" element={<ProtectedRoute organization><OrganizationsPage /></ProtectedRoute>} />
        <Route path="ehmis" element={<ProtectedRoute roles={["facility_admin", "public_health"]}><EhmisPage /></ProtectedRoute>} />
        <Route path="theatre" element={<ProtectedRoute roles={["nurse", "clinician", "facility_admin"]}><TheatrePage /></ProtectedRoute>} />
        <Route path="theatre/:id" element={<ProtectedRoute roles={["nurse", "clinician"]}><TheatreCasePage /></ProtectedRoute>} />
        <Route path="diagnostics" element={<ProtectedRoute roles={["nurse", "clinician", "laboratory", "lab_validator", "radiology", "radiographer", "radiologist"]}><DiagnosticsPage /></ProtectedRoute>} />
        <Route path="radiology" element={<ProtectedRoute roles={["nurse", "clinician", "radiology", "radiographer", "radiologist"]}><PackageGate entitlement="advanced-diagnostics" feature="Radiology and imaging reporting"><RadiologyPage /></PackageGate></ProtectedRoute>} />
        <Route path="radiology/reports/:id" element={<ProtectedRoute roles={["nurse", "clinician", "radiology", "radiographer", "radiologist"]}><RadiologyReportPage /></ProtectedRoute>} />
        <Route path="diagnostics/orders/:id" element={<ProtectedRoute roles={["nurse", "clinician", "laboratory", "lab_validator", "radiology", "radiographer", "radiologist"]}><OrderDetailPage /></ProtectedRoute>} />
        <Route path="pharmacy" element={<ProtectedRoute roles={["nurse", "midwife", "clinician", "specialist_clinician", "pharmacist", "facility_admin"]} excludeExperience={["drugshop"]}><PharmacyPage /></ProtectedRoute>} />
        <Route path="pharmacy-pos" element={<ProtectedRoute roles={["pharmacist", "finance", "facility_admin", "owner", "clinician", "specialist_clinician"]}><PharmacyPosPage /></ProtectedRoute>} />
        <Route path="finance" element={<ProtectedRoute roles={["finance", "facility_admin"]}><FinancePage /></ProtectedRoute>} />
        <Route path="finance/invoices/:id" element={<ProtectedRoute roles={["finance", "facility_admin"]}><InvoiceDetailPage /></ProtectedRoute>} />
        <Route path="finance/receipts/:paymentId" element={<ProtectedRoute roles={CASHIER_ROLES}><ReceiptPage /></ProtectedRoute>} />
        <Route path="pos" element={<ProtectedRoute roles={CASHIER_ROLES}><PointOfSalePage /></ProtectedRoute>} />
        <Route path="price-list" element={<ProtectedRoute roles={CASHIER_ROLES}><PriceListPage /></ProtectedRoute>} />
        <Route path="price-book" element={<ProtectedRoute roles={["finance", "facility_admin", "facility_finance_manager", "billing_officer", "auditor"]}><FacilityPriceBookPage /></ProtectedRoute>} />
        <Route path="price-book-pos" element={<ProtectedRoute roles={["pharmacist", "finance", "facility_admin", "owner", "billing_officer"]}><PriceBookPosPage /></ProtectedRoute>} />
        <Route path="subscription" element={<ProtectedRoute staff><SubscriptionPage /></ProtectedRoute>} />
        <Route path="platform-billing" element={<ProtectedRoute platform><PlatformBillingPage /></ProtectedRoute>} />
        <Route path="platform-observability" element={<ProtectedRoute platform><PlatformObservabilityPage /></ProtectedRoute>} />
        <Route path="support-center" element={<ProtectedRoute platform><SupportCenterPage /></ProtectedRoute>} />
        <Route path="visits" element={<ProtectedRoute roles={VISIT_ROLES}><VisitsPage /></ProtectedRoute>} />
        <Route path="work-queues/:department" element={<ProtectedRoute roles={VISIT_ROLES}><WorkQueuePage /></ProtectedRoute>} />
        <Route path="programmes" element={<ProtectedRoute roles={["nurse", "clinician"]}><ProgrammesPage /></ProtectedRoute>} />
        <Route path="public-health" element={<ProtectedRoute roles={["public_health", "facility_admin"]}><PublicHealthPage /></ProtectedRoute>} />
        <Route path="telehealth" element={<ProtectedRoute roles={["nurse", "clinician"]}><TelehealthPage /></ProtectedRoute>} />
        <Route path="devices" element={<ProtectedRoute roles={["nurse", "clinician", "facility_admin"]}><DevicesPage /></ProtectedRoute>} />
        <Route path="ai" element={<ProtectedRoute roles={["nurse", "clinician"]}><AIPage /></ProtectedRoute>} />
        <Route path="ai/chat" element={<ProtectedRoute roles={["nurse", "midwife", "clinician", "specialist_clinician", "pharmacist"]}><AIChatPage /></ProtectedRoute>} />
        <Route path="content" element={<ProtectedRoute><ContentPage /></ProtectedRoute>} />
        <Route path="portal" element={<ProtectedRoute patient><PatientPortalPage /></ProtectedRoute>} />
        <Route path="portal/consents" element={<ProtectedRoute patient><ConsentPage /></ProtectedRoute>} />
        <Route path="portal/access" element={<ProtectedRoute patient><AccessHistoryPage /></ProtectedRoute>} />
        <Route path="portal/assistant" element={<ProtectedRoute patient><AIChatPage /></ProtectedRoute>} />
        <Route path="credentials" element={<ProtectedRoute><CredentialsPage /></ProtectedRoute>} />
        <Route path="documents" element={<ProtectedRoute roles={["clinician", "nurse", "records", "receptionist", "facility_admin", "hr", "quality"]}><DocumentsPage /></ProtectedRoute>} />
        <Route path="workforce" element={<ProtectedRoute roles={["hr", "facility_admin", "clinician", "nurse"]}><WorkforcePage /></ProtectedRoute>} />
        <Route path="clinical-consent" element={<ProtectedRoute roles={["clinician", "specialist_clinician", "nurse", "records", "facility_admin", "medical_director"]}><ConsentCentrePage /></ProtectedRoute>} />
        <Route path="procedures" element={<ProtectedRoute roles={["clinician", "specialist_clinician", "nurse", "facility_admin", "medical_director"]}><ProceduresPage /></ProtectedRoute>} />
        <Route path="clinical-governance" element={<ProtectedRoute roles={["facility_admin", "clinician", "specialist_clinician", "hr"]}><ClinicalGovernancePage /></ProtectedRoute>} />
        <Route path="payroll" element={<ProtectedRoute roles={["hr", "facility_admin", "finance"]}><PayrollPage /></ProtectedRoute>} />
        <Route path="onboarding" element={<ProtectedRoute><OnboardingPage /></ProtectedRoute>} />
        <Route path="caregivers" element={<ProtectedRoute patient><CaregiversPage /></ProtectedRoute>} />
        <Route path="caregiver-requests" element={<ProtectedRoute roles={["facility_admin", "records"]}><CaregiversPage /></ProtectedRoute>} />
        <Route path="onboarding-workflow" element={<ProtectedRoute><OnboardingWorkflowPage /></ProtectedRoute>} />
        <Route path="catalogue-editor" element={<ProtectedRoute><CatalogueEditorPage /></ProtectedRoute>} />
        <Route path="global-catalogue" element={<ProtectedRoute platform><GlobalCataloguePage /></ProtectedRoute>} />
        <Route path="price-lists" element={<ProtectedRoute roles={["finance", "facility_admin"]}><PriceListManagerPage /></ProtectedRoute>} />
        <Route path="reports" element={<ProtectedRoute><ReportsPage /></ProtectedRoute>} />
        <Route path="patient-merges" element={<ProtectedRoute roles={["facility_admin", "records"]}><PatientMergesPage /></ProtectedRoute>} />
        <Route path="admin" element={<ProtectedRoute roles={["facility_admin"]}><AdminPage /></ProtectedRoute>} />
        <Route path="provider-directory" element={<ProtectedRoute roles={["facility_admin"]}><ProviderDirectoryPage /></ProtectedRoute>} />
        <Route path="promotions" element={<ProtectedRoute roles={["facility_admin"]}><PromotionsPage /></ProtectedRoute>} />
        <Route path="directory-governance" element={<ProtectedRoute platform><DirectoryGovernancePage /></ProtectedRoute>} />
        <Route path="platform-integrations" element={<ProtectedRoute platform><PlatformIntegrationsPage /></ProtectedRoute>} />
        <Route path="reviewer" element={<ProtectedRoute platform><ReviewerPage /></ProtectedRoute>} />
        <Route path="security" element={<ProtectedRoute><SecurityPage /></ProtectedRoute>} />
        <Route path="offline" element={<ProtectedRoute staff><OfflinePage /></ProtectedRoute>} />
        <Route path="notifications" element={<ProtectedRoute><NotificationsPage /></ProtectedRoute>} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
