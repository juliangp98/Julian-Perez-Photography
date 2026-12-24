import { redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import { getAdminSession } from "@/lib/auth-cookies";
import { getClientFull, getProjectForEmail } from "@/lib/clients";
import { getBooking, getBookingSessionsForEmail, surprisesAmong } from "@/lib/bookings-store";
import { bookingViewProps, clientViewProps } from "@/lib/portal-view";
import SubNav, { ADMIN_TABS } from "@/components/ui/SubNav";
import PortalProjectView from "@/components/portal/PortalProjectView";
import PortalBookingView from "@/components/portal/PortalBookingView";

// "View as client": the project as its client sees it in the portal, from the
// same projection and the same view, read-only, with a banner. Owner-only. It
// reads as the client: their own rows say "You", the partner's name them. A
// booking's session shows its booking's page, as the session's client sees
// it (each section in the role they have on it, and the booking's own
// contract and payments when they own every session), with the session's own
// section at `#session-<id>`.
export const metadata: Metadata = {
  title: "View as client · Admin",
  robots: { index: false, follow: false },
};

// What this page's reads of a booking are tagged with in Sentry.
const ROUTE = "admin/view-as-client";

export default async function AdminViewAsClientPage({ params }: { params: Promise<{ id: string }> }) {
  if (!(await getAdminSession())) redirect("/admin");
  const { id } = await params;
  const full = await getClientFull(id);
  // The client's own read of the project, as the portal makes it, read as
  // the client.
  const viewer = full?.email ? { email: full.email, as: "client" as const } : undefined;
  const booking = viewer ? await getBooking(full?.bundleId, ROUTE) : null;
  const owned = booking && viewer ? await getBookingSessionsForEmail(booking, viewer.email) : undefined;
  const record = viewer && !owned?.sessions.length ? await getProjectForEmail(id, viewer.email, surprisesAmong) : null;

  return (
    <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
      <SubNav items={ADMIN_TABS} logoutAction="/admin/logout" />
      <Link
        href={`/admin/projects/${id}`}
        className="mt-6 inline-block text-xs uppercase tracking-[0.2em] text-muted hover:text-foreground"
      >
        ← Back to the project
      </Link>
      {booking && owned?.sessions.length ? (
        <PortalBookingView {...await bookingViewProps(booking, owned, ROUTE)} preview />
      ) : record ? (
        <PortalProjectView {...await clientViewProps(record, "owner", viewer)} preview />
      ) : (
        <p className="mt-8 rounded-lg border border-dashed border-border p-8 text-muted">
          {full ? "This project has no client email, so there is no client page to show." : "That project couldn’t be found."}
        </p>
      )}
    </section>
  );
}
