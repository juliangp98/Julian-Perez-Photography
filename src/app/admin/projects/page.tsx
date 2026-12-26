import {
  contactLine,
  daysUntil,
  formatEventDate,
  formatHumanDate,
  studioToday,
} from "@/lib/field-format";
import { redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import * as Sentry from "@sentry/nextjs";
import { getAdminSession } from "@/lib/auth-cookies";
import { listClients, type ClientRecordFull } from "@/lib/clients";
import type { BookingTag } from "@/lib/bookings";
import { attachBookings } from "@/lib/bookings-store";
import { statusTitle } from "@/lib/labels";
import { serviceTitle } from "@/lib/services-data";
import SubNav, { ADMIN_TABS } from "@/components/ui/SubNav";
import { projectDisplayName } from "@/lib/project-name";
import ProjectSearch from "@/components/admin/ProjectSearch";
import TodayList from "@/components/admin/TodayList";
import NewProjectForm from "@/components/forms/NewProjectForm";
import Badge from "@/components/ui/Badge";
import { aiEnabled } from "@/lib/ai/ai";
import { getServices } from "@/lib/content";
import { listedName, todayListFor } from "@/lib/today-list";
import { liveFollowUp } from "@/lib/follow-up";
import { runningHold } from "@/lib/project-state";
import Panel from "@/components/ui/Panel";
import { unfinishedSetup } from "@/lib/config";

export const metadata: Metadata = {
  title: "Projects · Admin",
  robots: { index: false, follow: false },
};

// The board's phases, in pipeline order. Closed projects start folded away.
const PHASES: { key: string; title: string; statuses: string[]; folded?: boolean }[] = [
  {
    key: "leads",
    title: "Leads",
    statuses: ["new-inquiry", "responded", "in-conversation", "proposal-sent"],
  },
  { key: "booked", title: "Booked", statuses: ["booked", "contract-signed", "planning", "scheduled"] },
  { key: "production", title: "In production", statuses: ["shot", "editing"] },
  { key: "delivered", title: "Delivered", statuses: ["delivered", "complete"] },
  { key: "closed", title: "Closed", statuses: ["archived", "lost", "declined"], folded: true },
];

// A project on the board, with the booking it's a session of (BookingTag).
type BoardRow = ClientRecordFull & BookingTag;

// The name a card's chip shows: its booking's, or, for a group older code
// made that isn't a booking (two or more projects sharing a `bundle_id` with
// different people on them), the group's own. Nothing for a one-off.
function groupLabel(r: BoardRow): string | undefined {
  return r.booking ? r.booking.label : r.rawGroup ? r.bundleLabel : undefined;
}

// What's next on a project, in one line: its follow-up while that shows
// (liveFollowUp), or a date hold.
function nextLine(r: BoardRow, today: string): string | null {
  const next = liveFollowUp(r, today);
  if (next) {
    return `Follow up ${formatHumanDate(next.at, { month: "short" })}${next.note ? `: ${next.note}` : ""}`;
  }
  const hold = runningHold(r, today);
  return hold ? `Date held until ${formatHumanDate(hold, { month: "short" })}` : null;
}

function ProjectCard({ r, today }: { r: BoardRow; today: string }) {
  const next = nextLine(r, today);
  // On a booking's session, the booking's last contact, the same on each of
  // its sessions' cards.
  const last = r.booking ?? r;
  const contact = contactLine(last.lastInAt, last.lastOutAt, today);
  const group = groupLabel(r);
  return (
    <Panel className="min-w-0 hover:border-foreground transition">
      <Link href={`/admin/projects/${r.id}`} className="block">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <div className="min-w-0 wrap-break-word font-serif text-xl">{listedName(r)}</div>
          <Badge tone="muted">{statusTitle(r.status)}</Badge>
        </div>
        <div className="mt-2 text-sm text-muted">
          {[serviceTitle(r.serviceType), formatEventDate(r.eventDate, { month: "short" })]
            .filter(Boolean)
            .join(" · ") || "No service or date yet"}
        </div>
        {next && <div className="mt-1 text-sm">{next}</div>}
        {contact && <div className="mt-1 text-xs text-muted">{contact}</div>}
        {group && (
          <div className="mt-2">
            <Badge tone="gold">
              <span aria-hidden>↔</span> {group}
            </Badge>
          </div>
        )}
      </Link>
    </Panel>
  );
}

export default async function AdminProjectsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; service?: string }>;
}) {
  if (!(await getAdminSession())) redirect("/admin");

  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  // Every word has to be there, in any order.
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const serviceFilter = sp.service ?? "";

  const [clients, catalog] = await Promise.all([listClients(), getServices()]);
  const today = studioToday();
  // Each project with its booking, and each booking's session with the
  // booking's last contact as of today (the day Today's rows are worked out
  // for). A failed read of the bookings leaves the board as it was before
  // them: no chips, and each card and Today row reading its own contact.
  let all: BoardRow[] = clients;
  try {
    all = await attachBookings(clients, "admin/projects", { today });
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "admin/projects", stage: "bookings" }, level: "warning" });
  }

  // Today: what needs the owner now, from every project, whatever the filters.
  const rows = todayListFor(all, catalog, today);

  // Service options for the dropdown — the distinct service types in play.
  const services = [
    ...new Set(all.map((r) => r.serviceType).filter(Boolean) as string[]),
  ]
    .sort()
    .map((s) => ({ value: s, label: serviceTitle(s) ?? s }));

  const filtered = all.filter((r) => {
    if (serviceFilter && (r.serviceType ?? "") !== serviceFilter) return false;
    if (words.length) {
      // The people on it as well: the partner's address and name, and the
      // Cc list; and the booking it's in.
      const hay = [
        r.clientName,
        r.email,
        r.partnerEmail,
        r.partnerName,
        ...(r.ccEmails ?? []),
        r.serviceType,
        serviceTitle(r.serviceType),
        r.projectName,
        projectDisplayName(r),
        groupLabel(r),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });

  const hasFilters = !!(q || serviceFilter);
  const known = new Set(PHASES.flatMap((g) => g.statuses));
  const other = filtered.filter((r) => !known.has(r.status ?? ""));

  return (
    <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
      <SubNav items={ADMIN_TABS} logoutAction="/admin/logout" />
      <h1 className="mt-8 font-serif text-4xl">Projects</h1>
      <p className="mt-2 text-muted">
        {hasFilters
          ? `${filtered.length} of ${all.length} project${all.length === 1 ? "" : "s"}`
          : `${all.length} project${all.length === 1 ? "" : "s"}`}
      </p>

      {/* What's missing is listed on the Links page; the board points to it. */}
      {unfinishedSetup().length > 0 && (
        <p className="mt-6 text-sm text-danger">
          Setup isn&rsquo;t finished.{" "}
          <Link href="/admin/links#setup" className="underline underline-offset-4">
            See what&rsquo;s missing
          </Link>
        </p>
      )}

      <div className="mt-8">
        <TodayList rows={rows} today={today} />
      </div>

      <div className="mt-6">
        {/* Hidden services too: a project can be of one the site doesn't list. */}
        <NewProjectForm services={catalog.map(({ slug, title }) => ({ slug, title }))} />
      </div>

      {all.length > 0 && (
        <div className="mt-8">
          <ProjectSearch
            initialQuery={q}
            initialService={serviceFilter}
            services={services}
            canAsk={aiEnabled()}
            filtered={hasFilters}
          />
        </div>
      )}

      {all.length === 0 ? (
        <div className="mt-12 p-8 border border-dashed border-border rounded-lg text-center text-muted">
          No client records yet. Inquiries and questionnaire submissions appear
          here automatically once the Supabase store is configured.
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-12 p-8 border border-dashed border-border rounded-lg text-center text-muted">
          No projects match your search.{" "}
          <Link
            href="/admin/projects"
            className="underline hover:text-foreground"
          >
            Clear it
          </Link>
        </div>
      ) : (
        <div className="mt-10 space-y-14">
          {PHASES.map((g) => {
            const items = filtered.filter((r) => g.statuses.includes(r.status ?? ""));
            if (items.length === 0) return null;
            // Booked shoots read soonest first; the rest keep the latest activity first.
            if (g.key === "booked") {
              items.sort((a, b) => (daysUntil(a.eventDate) ?? 1e9) - (daysUntil(b.eventDate) ?? 1e9));
            }
            const grid = (
              <div className="mt-5 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                {items.map((r) => (
                  <ProjectCard key={r.id} r={r} today={today} />
                ))}
              </div>
            );
            const heading = (
              <>
                {g.title} <span className="text-base text-muted">({items.length})</span>
              </>
            );
            return g.folded ? (
              <details key={g.key}>
                <summary className="cursor-pointer">
                  <h2 className="inline font-serif text-2xl">{heading}</h2>
                </summary>
                {grid}
              </details>
            ) : (
              <div key={g.key}>
                <h2 className="font-serif text-2xl">{heading}</h2>
                {grid}
              </div>
            );
          })}
          {other.length > 0 && (
            <div>
              <h2 className="font-serif text-2xl">Other</h2>
              <div className="mt-5 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                {other.map((r) => (
                  <ProjectCard key={r.id} r={r} today={today} />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
