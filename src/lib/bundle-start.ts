// Starting a bundle's booking from a project ("Start a bundle" on its
// Details tab): which projects can, what the form shows for each bundle, and
// what start_bundle_booking (supabase/schema.sql) is given to write. The page
// and the route both work it out here, so what's shown is what's written. The
// form gets words and dates only, so the bundles stay out of the browser.
// Pure.

import { addOnText } from "./add-ons";
import { BOOKING_REFUSAL, bookingPair, hasPaperwork, openLead, samePair, sessionOpen, type BookingSession } from "./bookings";
import {
  BUNDLES,
  bundleById,
  bundleHasService,
  bundleNamed,
  bundleSchedule,
  bundleStartLine,
  bundleStartedLine,
  missingBundleLine,
  sessionCount,
  startingSession,
  type Bundle,
  type BundleCatalog,
  type BundleId,
  type BundleSession,
  type PlannedPayment,
} from "./bundles";
import { eventDay, formatEventDate, listOf } from "./field-format";
import { serviceTitle } from "./services-data";

// What starting reads of the project.
export type StartingProject = Pick<
  BookingSession,
  "id" | "status" | "serviceType" | "package" | "projectName" | "eventDate" | "email" | "partnerEmail" | "addOns" | "documents"
>;

// Whether a bundle can be started from this project at all: one of them
// includes its service, and it's an open lead or at Booked. (One already in a
// booking is its caller's to refuse.)
export function canStartBundle(
  project: Pick<StartingProject, "status" | "serviceType">,
  bundles: readonly { id: BundleId }[] = BUNDLES,
): boolean {
  return (
    (openLead(project.status) || project.status === "booked") &&
    bundles.some((b) => {
      const defined = bundleById(b.id);
      return !!defined && bundleHasService(defined, project.serviceType);
    })
  );
}

// What has to change on the project first, or undefined when nothing does.
export function startRefusal(project: Pick<StartingProject, "email" | "documents">): string | undefined {
  if (!project.email?.trim()) return BOOKING_REFUSAL.noEmail;
  return hasPaperwork(project.documents) ? BOOKING_REFUSAL.ownPaper : undefined;
}

// ── What the form shows ──

export type StartRow = {
  // The session's name, numbered where the bundle has two alike.
  name: string;
  // The session this project becomes.
  mine: boolean;
  // The project's own day, written out, which starting never changes.
  day?: string;
  // Its date in words ("Fall 2027"), kept unless a day is picked.
  words?: string;
};

export type StartChoice = {
  id: BundleId;
  name: string;
  rows: StartRow[];
  // The total, its payments and the retainer.
  money: string;
  // The total as shown, which the route checks against today's.
  totalCents: number;
  // What to know before starting. None of it stops him.
  notes: string[];
  // What the client sees as soon as it's started.
  sees: string;
  // What the form says once it is.
  started: string;
};

export type BundleOffer = {
  // Why none can be started on the project as it stands.
  refusal?: string;
  // The bundle its package names.
  named?: BundleId;
  choices: StartChoice[];
  // A line for each bundle left out, with why.
  missing: string[];
};

const withArticle = (name: string) => `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`;

function numbered(names: readonly string[]): string[] {
  return names.map((name, i) =>
    names.filter((n) => n === name).length > 1
      ? `${name} (${names.slice(0, i + 1).filter((n) => n === name).length})`
      : name,
  );
}

function startNotes(bundle: Bundle, project: StartingProject, others: readonly StartingProject[]): string[] {
  const mine = startingSession(bundle, project);
  const pair = bookingPair(project.email, project.partnerEmail);
  // The client's open projects the bundle's other sessions could have been.
  const rest = bundle.sessions.filter((_, i) => i !== mine).map((s) => s.service as string);
  const theirs = [
    ...new Set(
      others
        .filter((p) => p.id !== project.id && sessionOpen(p.status) && samePair(bookingPair(p.email, p.partnerEmail), pair))
        .flatMap((p) => (p.serviceType && rest.includes(p.serviceType) ? [p.serviceType] : [])),
    ),
  ].map((service) => `${withArticle(serviceTitle(service) ?? service)} project`);
  const own = project.package?.trim();
  const expected =
    !own ||
    bundleNamed(own)?.id === bundle.id ||
    bundle.sessions.some((s) => s.service === project.serviceType && s.package === own);
  const addOns = (project.addOns ?? []).map(addOnText);
  return [
    ...(bundle.surprise && pair.length > 1
      ? ["The partner on this project will see the booking's name and sessions in the portal."]
      : []),
    ...(theirs.length
      ? [
          `They also have ${listOf(theirs)}. To use ${theirs.length === 1 ? "it" : "them"}, turn this into a booking, add ${
            theirs.length === 1 ? "that project" : "those projects"
          }, then set the package and total.`,
        ]
      : []),
    ...(expected ? [] : [`${own} will be replaced by ${bundle.name}.`]),
    ...(addOns.length ? [`The total leaves out this project's add-ons: ${addOns.join("; ")}.`] : []),
  ];
}

function startChoice(bundle: Bundle, project: StartingProject, others: readonly StartingProject[]): StartChoice {
  const mine = startingSession(bundle, project);
  const names = numbered(bundle.sessions.map((s) => s.name));
  const date = formatEventDate(project.eventDate);
  const plan = startPlan(bundle, project, []);
  return {
    id: bundle.id,
    name: bundle.name,
    rows: names.map((name, i) => ({
      name,
      mine: i === mine,
      ...(i === mine && date ? (eventDay(project.eventDate) ? { day: date } : { words: date }) : {}),
    })),
    money: bundleStartLine(bundle),
    totalCents: bundle.priceCents,
    notes: startNotes(bundle, project, others),
    sees: `The client will see ${sessionCount(names.length)}, the total and ${plan.payments.length} payments in the portal right away.`,
    started: bundleStartedLine(bundle),
  };
}

// The form's data on a project in no booking, or undefined where it isn't
// shown. `others` are the client's projects that aren't in a booking.
export function bundleOffer(
  project: StartingProject,
  { offered, missing }: BundleCatalog,
  others: readonly StartingProject[],
): BundleOffer | undefined {
  if (!canStartBundle(project)) return undefined;
  const refusal = startRefusal(project);
  if (refusal) return { refusal, choices: [], missing: [] };
  const choices = offered
    .filter((b) => canStartBundle(project, [b]))
    .map((b) => startChoice(b, project, others));
  const named = bundleNamed(project.package)?.id;
  return {
    ...(choices.some((c) => c.id === named) ? { named } : {}),
    choices,
    missing: missing.filter((b) => canStartBundle(project, [b])).map(missingBundleLine),
  };
}

// ── What starting writes ──

// A session of the bundle the project isn't.
export type PlannedSession = {
  serviceType: string;
  includedIn: string;
  eventDate?: string;
  projectName?: string;
  status: string;
};

export type StartPlan = {
  // What changes on the project: the bundle's name as its package, the day
  // picked when it had none, and a name when it has none and the bundle gives
  // its session one.
  project: { package: string; eventDate?: string; projectName?: string };
  // The others, in the bundle's order.
  sessions: PlannedSession[];
  totalCents: number;
  payments: PlannedPayment[];
};

// `days` are the ones picked, in the bundle's order. A day the project already
// has stays, whatever was picked for its row, and its payment goes by it. The
// other sessions start where the project is, a New inquiry's at In
// conversation. The bundle's prices are the ones given.
export function startPlan(
  bundle: Bundle,
  project: Pick<StartingProject, "status" | "serviceType" | "package" | "projectName" | "eventDate">,
  days: readonly (string | null | undefined)[],
): StartPlan {
  const planned: readonly BundleSession[] = bundleById(bundle.id)?.sessions ?? bundle.sessions;
  const mine = startingSession(bundle, project);
  const had = eventDay(project.eventDate);
  const dates = planned.map((_, i) => (i === mine && had ? had : eventDay(days[i])));
  const nameOf = (i: number) => (planned[i]?.namesProject ? { projectName: planned[i].name } : {});
  const status = !project.status || project.status === "new-inquiry" ? "in-conversation" : project.status;
  return {
    project: {
      package: bundle.name,
      ...(!had && dates[mine] ? { eventDate: dates[mine] } : {}),
      ...(project.projectName?.trim() ? {} : nameOf(mine)),
    },
    sessions: planned.flatMap((s, i) =>
      i === mine
        ? []
        : [
            {
              serviceType: s.service,
              includedIn: bundle.name,
              ...(dates[i] ? { eventDate: dates[i] } : {}),
              ...nameOf(i),
              status,
            },
          ],
    ),
    totalCents: bundle.priceCents,
    payments: bundleSchedule(bundle.priceCents, dates),
  };
}

// The package the project gives up, for the log: none when it had none, or
// had this bundle's already.
export function packageBefore(bundle: Pick<Bundle, "id">, project: Pick<StartingProject, "package">): string | undefined {
  const own = project.package?.trim();
  return own && bundleNamed(own)?.id !== bundle.id ? own : undefined;
}
