import { redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import * as Sentry from "@sentry/nextjs";
import { getSession } from "@/lib/auth-cookies";
import { getProjectForViewer } from "@/lib/clients";
import { getBooking, surprisesAmong } from "@/lib/bookings-store";
import { clientViewProps } from "@/lib/portal-view";
import SubNav, { CLIENT_TABS } from "@/components/ui/SubNav";
import PortalProjectView from "@/components/portal/PortalProjectView";

// One project view: the client-safe projection (or a second photographer's
// narrower one), plus the stage facts listStageFacts lets out, gated to the
// signed-in person's email (getProjectForViewer), so nobody can open a project
// id that isn't theirs. The client and the partner each read it in their own
// role on this project (the same address can be the client on one project and
// the partner on another). A booking's session is shown on its booking's page
// instead, so its owners are sent there, at the session's own section; the
// project's address in emails keeps working that way. A second photographer
// stays here and no booking is read for them, and a project whose
// `bundle_id` no booking names is a one-off and stays here too.
export const metadata: Metadata = {
  title: "Your project",
  robots: { index: false, follow: false },
};

// The booking an owner's project is a session of, or none. A failed read
// shows the project's own page and is reported; a store without the
// bookings table answers none (getBooking).
async function bookingFor(bundleId?: string): Promise<string | undefined> {
  if (!bundleId) return undefined;
  try {
    return (await getBooking(bundleId, "portal/project"))?.id;
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "portal/project", stage: "booking" }, level: "warning" });
    return undefined;
  }
}

export default async function PortalProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/portal");
  const { id } = await params;
  const viewer = await getProjectForViewer(id, session.email, surprisesAmong);
  const booking = viewer?.viewerRole === "owner" ? await bookingFor(viewer.record.bundleId) : undefined;
  // Outside any try: redirect works by throwing.
  if (viewer && booking) redirect(`/portal/bookings/${booking}#session-${viewer.record.id}`);

  return (
    <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
      <SubNav items={CLIENT_TABS} logoutAction="/portal/logout" />
      <Link
        href="/portal/dashboard"
        className="mt-6 inline-block text-xs uppercase tracking-[0.2em] text-muted hover:text-foreground"
      >
        ← Your projects
      </Link>
      {viewer ? (
        <PortalProjectView {...await clientViewProps(viewer.record, viewer.viewerRole, viewer.viewer)} />
      ) : (
        <>
          <h1 className="mt-4 font-serif text-3xl">Project not found</h1>
          <p className="mt-3 text-muted">
            That project isn&rsquo;t on your account. Head back to your projects.
          </p>
        </>
      )}
    </section>
  );
}
