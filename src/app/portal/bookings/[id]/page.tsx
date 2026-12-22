import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import * as Sentry from "@sentry/nextjs";
import { getSession } from "@/lib/auth-cookies";
import { getBooking, getBookingSessionsForEmail } from "@/lib/bookings-store";
import { bookingViewProps, ownsEverySession } from "@/lib/portal-view";
import SubNav, { CLIENT_TABS } from "@/components/ui/SubNav";
import PortalBookingView from "@/components/portal/PortalBookingView";

// One booking's page: the sessions of it that the signed-in person owns, as
// its client or its partner (getBookingSessionsForEmail), each read in that
// person's role on it. Anyone else gets a 404, whether or not the booking
// exists: a stranger, a second photographer (who never reads a booking), an
// id that isn't one, or a booking that has ended. Fewer sessions owned than
// the booking holds means a session's people were changed by hand; only the
// owned ones show, without the booking's own contract and payments, which
// bookingViewProps reads for a person who owns them all, and that's reported.
export const metadata: Metadata = {
  title: "Your booking",
  robots: { index: false, follow: false },
};

// What this page's reads and reports are tagged with in Sentry.
const ROUTE = "portal/booking";

export default async function PortalBookingPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) redirect("/portal");
  const { id } = await params;
  const booking = await getBooking(id, ROUTE);
  if (!booking) notFound();
  const owned = await getBookingSessionsForEmail(booking, session.email);
  if (!owned.sessions.length) notFound();
  if (!ownsEverySession(owned)) {
    Sentry.captureMessage("A booking's sessions don't all share its pair of addresses", {
      level: "warning",
      tags: { route: ROUTE, stage: "pair" },
    });
  }

  return (
    <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
      <SubNav items={CLIENT_TABS} logoutAction="/portal/logout" />
      <Link
        href="/portal/dashboard"
        className="mt-6 inline-block text-xs uppercase tracking-[0.2em] text-muted hover:text-foreground"
      >
        ← Your projects
      </Link>
      <PortalBookingView {...await bookingViewProps(booking, owned, ROUTE)} />
    </section>
  );
}
