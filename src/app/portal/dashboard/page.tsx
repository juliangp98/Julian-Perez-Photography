import { redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import { getSession } from "@/lib/auth-cookies";
import { listPortalProjects, type ClientRecordSafe } from "@/lib/clients";
import { getServiceNames } from "@/lib/content";
import { getBookingSessionsForEmail, listBookings, surprisesOnce } from "@/lib/bookings-store";
import { groupable, groupableBooking } from "@/lib/bookings";
import { ownsEverySession, portalStageFacts } from "@/lib/portal-view";
import { formatEventDate } from "@/lib/field-format";
import { shownLabel, type StageProject } from "@/lib/client-status";
import { services } from "@/lib/services-data";
import { UMBRELLAS, type Umbrella } from "@/lib/types";
import AreaPage from "@/components/area/AreaPage";
import BookingCard, { StageBar } from "@/components/portal/BookingCard";
import PortalClosing from "@/components/portal/PortalClosing";
import PortalGrouping from "@/components/portal/PortalGrouping";
import NewProjectForm from "@/components/forms/NewProjectForm";
import { projectDisplayName, sessionNames } from "@/lib/project-name";
import Badge from "@/components/ui/Badge";
import Label from "@/components/ui/Label";

// The portal home: a menu of the signed-in person's projects. Each booking
// they're on comes first, as one card (BookingCard) linking to its page and
// to each of its sessions there, in the order its first session comes in
// listPortalProjects' (their own projects newest first, then the ones
// they're the partner on); then the rest, grouped by photographic category
// (umbrella) in the same card style as the services / galleries pages, each
// opening in the role the person has on it; then the ones shared with them
// as a second photographer. Projects whose `bundle_id` no booking names are
// listed with the rest, in no group. Below them, the person can group their
// own open leads into a booking, or take one out (PortalGrouping), when they
// have something to group.
export const metadata: Metadata = {
  title: "Your projects",
  robots: { index: false, follow: false },
};

const SERVICE_UMBRELLA: Record<string, Umbrella> = Object.fromEntries(
  services.map((s) => [s.slug, s.umbrella]),
);
const UMBRELLA_TITLE: Record<string, string> = Object.fromEntries(
  UMBRELLAS.map((u) => [u.id, u.title]),
);

function ProjectCard({
  p,
  stage,
}: {
  p: ClientRecordSafe;
  // What its stage tracker reads; the card shows the same steps, small.
  stage?: StageProject;
}) {
  const facts = stage ?? { status: p.status };
  return (
    <Link
      href={`/portal/projects/${p.id}`}
      className="block min-w-0 rounded-lg border border-border bg-white p-5 transition hover:border-foreground"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="min-w-0 wrap-break-word font-serif text-xl">{projectDisplayName(p)}</div>
        <Badge tone="gold">{shownLabel(facts, p.status)}</Badge>
      </div>
      {p.eventDate && (
        <div className="mt-2 text-sm text-muted">{formatEventDate(p.eventDate)}</div>
      )}
      <StageBar stage={facts} />
    </Link>
  );
}

export default async function PortalProjectsMenuPage() {
  const session = await getSession();
  if (!session) redirect("/portal");
  const surprises = surprisesOnce();
  const [all, offered] = await Promise.all([
    listPortalProjects(session.email, surprises),
    getServiceNames(),
  ]);
  // Projects the viewer owns, as the client or the partner, drive the
  // bookings, the category grouping and the owner actions; projects shared
  // with this viewer (as a second photographer) render in their own
  // read-only group.
  const projects = all.filter((p) => p.viewerRole === "owner");
  const shared = all.filter((p) => p.viewerRole === "collaborator");

  // The bookings among their projects, in the order each one's first session
  // comes, each with its sessions as this person owns them, in session order.
  const bookingRows = await listBookings(
    projects.map((p) => p.bundleId),
    "portal/dashboard",
  );
  const order = [
    ...new Set(projects.map((p) => p.bundleId).filter((id): id is string => !!id && bookingRows.has(id))),
  ];
  const owned = await Promise.all(
    order.map((id) => getBookingSessionsForEmail(bookingRows.get(id), session.email, surprises)),
  );
  const bookings = order
    .map((id, i) => ({
      id,
      label: bookingRows.get(id)?.label ?? "",
      sessions: owned[i].sessions,
      // Named as the booking's page and the owner's pages name them.
      names: sessionNames(owned[i].sessions),
    }))
    .filter((b) => b.sessions.length > 0);
  const loose = projects.filter((p) => !(p.bundleId && bookingRows.has(p.bundleId)));
  // A booking's own contract and payments set where its sessions stand and
  // keep it from being regrouped. They're read only for the bookings this
  // person owns every session of, and nothing of them shows here.
  const whole = order.flatMap((id, i) => (ownsEverySession(owned[i]) ? [{ id, owned: owned[i] }] : []));
  const withMoney = await listBookings(
    whole.map((b) => b.id),
    "portal/dashboard",
    { money: "client" },
  );
  // A session read since the list (one joined meanwhile) gets its facts too.
  const listed = new Set(all.map((p) => p.id));
  const facts = await portalStageFacts(
    [
      ...all,
      ...bookings
        .flatMap((b) => b.sessions)
        .filter((s) => !listed.has(s.id))
        .map((s) => ({ id: s.id, viewerRole: "owner" as const, status: s.status })),
    ],
    whole.flatMap((b) => {
      const booking = withMoney.get(b.id);
      return booking ? [{ booking, owned: b.owned }] : [];
    }),
  );

  // What they may group: their bookings of open leads with no paperwork,
  // on a session or of the booking's own, and their other projects of the
  // same kind.
  const groupBookings = bookings
    .filter((b) => groupableBooking(b.sessions, withMoney.get(b.id)?.money))
    .map((b) => ({
      id: b.id,
      label: b.label,
      sessions: b.sessions.map((s) => ({ id: s.id, name: b.names.get(s.id) ?? "" })),
    }));
  const groupLoose = loose.filter(groupable).map((p) => ({ id: p.id, title: projectDisplayName(p) }));
  const canGroup =
    groupBookings.length + groupLoose.length >= 2 || groupBookings.some((b) => b.sessions.length >= 2);

  // Group loose projects by umbrella, in the canonical umbrella order.
  const byUmbrella = new Map<string, ClientRecordSafe[]>();
  for (const p of loose) {
    const u = (p.serviceType && SERVICE_UMBRELLA[p.serviceType]) || "other";
    const arr = byUmbrella.get(u) ?? [];
    arr.push(p);
    byUmbrella.set(u, arr);
  }
  const orderedUmbrellas = [
    ...UMBRELLAS.map((u) => u.id as string),
    "other",
  ].filter((u) => byUmbrella.has(u));

  return (
    <>
      <AreaPage>
        <Label>Your projects</Label>
        <h1 className="mt-2 font-serif text-4xl">Welcome back</h1>
        <p className="mt-3 text-muted">
          Pick a project to see its status, dates, documents, and to add details.
        </p>

        <div className="mt-8">
          <NewProjectForm audience="portal" services={offered} />
        </div>

        {all.length === 0 ? (
          <div className="mt-12 p-8 border border-dashed border-border rounded-lg text-center text-muted">
            Nothing here yet. Once you&rsquo;ve inquired or started a
            questionnaire, your projects will show up here.
          </div>
        ) : (
          <div className="mt-10 space-y-14">
            {bookings.map((b) => (
              <BookingCard
                key={b.id}
                id={b.id}
                label={b.label}
                sessions={b.sessions.map((s) => ({
                  id: s.id,
                  name: b.names.get(s.id) ?? "",
                  status: s.status,
                  eventDate: s.eventDate,
                  stage: facts.get(s.id) ?? { status: s.status },
                }))}
              />
            ))}

            {/* Loose projects, grouped by photographic category */}
            {orderedUmbrellas.map((u) => (
              <div key={u}>
                <h2 className="font-serif text-2xl">
                  {UMBRELLA_TITLE[u] ?? "Other"}
                </h2>
                <div className="mt-5 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                  {byUmbrella.get(u)!.map((p) => (
                    <ProjectCard key={p.id} p={p} stage={facts.get(p.id)} />
                  ))}
                </div>
              </div>
            ))}

            {/* Projects shared with this viewer as a second photographer —
                read-only, kept distinct from their own work. */}
            {shared.length > 0 && (
              <div>
                <h2 className="font-serif text-2xl">Shared with you</h2>
                <p className="mt-1 text-sm text-muted">
                  Projects you&rsquo;ve been added to as a second photographer
                  (view-only).
                </p>
                <div className="mt-5 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                  {shared.map((p) => (
                    <ProjectCard key={p.id} p={p} stage={facts.get(p.id)} />
                  ))}
                </div>
              </div>
            )}

            {canGroup && <PortalGrouping bookings={groupBookings} projects={groupLoose} />}
          </div>
        )}
      </AreaPage>
      <PortalClosing />
    </>
  );
}
