import { PageHeader } from "@medveris/ui";
import { NotificationsCenter } from "../components/NotificationsCenter";

export function NotificationsPage() {
  return (
    <div className="mv-stack">
      <PageHeader eyebrow="Inbox" title="Notifications" description="Facility activity you oversee, including patient registrations and medicines dispensed by clinical staff." />
      <NotificationsCenter />
    </div>
  );
}
