// The Booking Details of the bundle contract, for "Copy contract details" on a
// booking whose package is a bundle: the text to paste into the contract in
// Square, filled from what the booking holds, and the line that says what is
// still to fill in. The contract itself is a Square template, so its block is
// held here word for word, and the two change together. Anything the site
// doesn't know keeps the template's square bracket, and nothing is guessed.
// Pure.

import { addOnText, type ProjectAddOn } from "./add-ons";
import { retainerOf } from "./booking-money";
import type { BookingMoney, BookingSession } from "./bookings";
import {
  bundleNamed,
  bundleRetainer,
  matchSessions,
  sessionFacts,
  type MatchedSession,
  type SessionFacts,
} from "./bundles";
import { eventDay, formatHumanDate, listOf } from "./field-format";
import { formatDollars } from "./money";
import { placeShown } from "./place-name";
import { alonePricesFor, earliestMade } from "./price-history";
import { serviceNoun } from "./project-name";
import type { ServiceCategory } from "./types";

// The template's block, from "Booked for" to "Extra time".
export const CONTRACT_BLOCK = `Booked for: [Family members, with the names and ages of any children, and the due date of a baby on the way]
Bundle: [Name], [X] sessions

Session 1: [Type], [when], [length], at least [X] images, [place]. Price if booked alone: $[X]
Session 2: [Type], [when], [length], at least [X] images, [place]. Price if booked alone: $[X]
Session 3: [Type], [when], [length], at least [X] images, [place]. Price if booked alone: $[X]

Delivery: within [X] weeks of each session
Also included: None
Add-ons: None
Travel: Included
Use: Personal

Total price: $[X]
Retainer: $[X] (20% of the total), due when this Contract is signed, unless already paid
Payment plan: [Pay in full / By session / Set payments of $X, $X and $X]
Extra time: $100 per 30 minutes`;

// What the contract reads of a session.
export type ContractSession = Pick<
  BookingSession,
  "serviceType" | "package" | "projectName" | "includedIn" | "eventDate" | "createdAt"
> & {
  addOns?: ProjectAddOn[];
  locations?: { label?: string; address?: string }[];
};

type ContractServices = readonly Pick<ServiceCategory, "slug" | "packages" | "addOns" | "turnaroundDays">[];

export type ContractDetails = {
  text: string;
  // What is still to fill in and to check, for the line under the button.
  line: string;
};

const oneLine = (text: string | undefined) => text?.replace(/\s+/g, " ").trim() || undefined;

// A line of the block with its brackets filled in order. One with no value
// stays as the template has it.
function fill(line: string, ...values: (string | number | undefined)[]): string {
  let i = 0;
  return line.replace(/\[[^\]]*\]/g, (slot) => String(values[i++] ?? slot));
}

// An amount after the template's own dollar sign.
const dollars = (cents: number | undefined) => (cents === undefined ? undefined : formatDollars(cents).slice(1));

// One session's part of the block.
type Row = Pick<SessionFacts, "duration" | "photos" | "prints" | "aloneCents"> & {
  type: string;
  when?: string;
  place?: string;
};

function rowOf({ session, planned, real }: MatchedSession<ContractSession>, services: ContractServices): Row {
  const facts = real && sessionFacts(real, services);
  return {
    ...facts,
    // One the bundle doesn't have goes by its own name.
    type: (planned && real?.name) || oneLine(session.projectName) || serviceNoun(session.serviceType) || "Session",
    when: formatHumanDate(eventDay(session.eventDate)) || undefined,
    place: oneLine(placeShown(session.locations?.[0])),
  };
}

// The longest gallery turnaround among the sessions' services, in weeks,
// rounded up. None when any of them has none set.
function deliveryWeeks(sessions: readonly ContractSession[], services: ContractServices): number | undefined {
  const days = sessions.map((s) => services.find((v) => v.slug === s.serviceType)?.turnaroundDays ?? 0);
  return days.every((d) => d > 0) ? Math.ceil(Math.max(...days) / 7) : undefined;
}

// The payment plan in the template's words: what the client pays each time,
// the retainer back in the first. None unless the payments add up to the
// total.
function planWords(money: BookingMoney): string | undefined {
  const retainer = retainerOf(money);
  const later = money.payments.filter((p) => p.kind !== "retainer");
  const amounts = (later.length ? later : money.payments).map((p) => p.amountCents ?? 0);
  if (later.length && retainer) amounts[0] += retainer.amountCents ?? 0;
  if (!amounts.length || money.payments.some((p) => !p.amountCents)) return undefined;
  if (amounts.reduce((sum, cents) => sum + cents, 0) !== money.totalCents) return undefined;
  return amounts.length === 1 ? "Pay in full" : `Set payments of ${listOf(amounts.map(formatDollars))}`;
}

// What the sessions leave out of one thing, in a few words: "session 2's
// date", "both dates", "all 3 dates", "the dates of sessions 1 and 3".
function lacking(rows: readonly Row[], has: (row: Row) => unknown, one: string, many: string): string[] {
  const missing = rows.flatMap((row, i) => (has(row) ? [] : [String(i + 1)]));
  if (!missing.length) return [];
  if (missing.length === 1) return [`session ${missing[0]}'s ${one}`];
  if (missing.length === rows.length) return [`${rows.length === 2 ? "both" : `all ${rows.length}`} ${many}`];
  return [`the ${many} of sessions ${listOf(missing)}`];
}

// The contract details of a booking, or null when its package isn't a bundle.
// `sessions` is the whole booking in session order, and `services` the catalog
// as it is today: the prices alone are read as they were when the booking's
// first session was made (alonePricesFor).
export function bundleContract({
  money,
  sessions,
  services,
}: {
  money: BookingMoney | undefined;
  sessions: readonly ContractSession[];
  services: ContractServices;
}): ContractDetails | null {
  const bundle = bundleNamed(money?.packageName);
  if (!money || !bundle) return null;
  const since = earliestMade(sessions);
  const priced = services.map((s) => alonePricesFor(s, since));
  const matched = matchSessions(bundle, sessions);
  const rows = matched.map((m) => rowOf(m, priced));

  const weeks = deliveryWeeks(sessions, services);
  const total = money.totalCents;
  const fifth = total === undefined ? undefined : bundleRetainer(total);
  const retainer = retainerOf(money)?.amountCents ?? fifth;
  const plan = planWords(money);
  const addOns = matched.flatMap(({ session }) => (session.addOns ?? []).map(addOnText));
  const uncounted = rows.flatMap((row, i) => (row.prints ? [i + 1] : []));
  const included = [...(bundle.prints ? [bundle.prints.name] : []), ...uncounted.map((n) => `[X] prints from session ${n}`)];

  const text = CONTRACT_BLOCK.split("\n")
    .flatMap((line) => {
      switch (line.split(":")[0]) {
        case "Bundle":
          return fill(line, bundle.name, rows.length).replace(/\b1 sessions$/, "1 session");
        case "Session 1":
          return rows.map((row, i) =>
            fill(
              line.replace("Session 1", `Session ${i + 1}`),
              row.type,
              row.when,
              row.duration,
              row.photos,
              row.place,
              dollars(row.aloneCents),
            ),
          );
        case "Session 2":
        case "Session 3":
          return [];
        case "Delivery":
          return fill(line, weeks).replace(/\b1 weeks\b/, "1 week");
        case "Also included":
          return included.length ? line.replace("None", () => listOf(included)) : line;
        case "Add-ons":
          return addOns.length ? line.replace("None", () => addOns.join("; ")) : line;
        case "Total price":
          return fill(line, dollars(total));
        case "Retainer":
          return fill(retainer === fifth ? line : line.replace(" (20% of the total)", ""), dollars(retainer));
        case "Payment plan":
          return fill(line, plan);
        default:
          return line;
      }
    })
    .join("\n");

  const toFill = [
    "who it's for",
    ...lacking(rows, (r) => r.when, "date", "dates"),
    ...lacking(rows, (r) => r.place, "place", "places"),
    ...lacking(rows, (r) => r.duration, "length", "lengths"),
    ...lacking(rows, (r) => r.photos, "photo count", "photo counts"),
    ...lacking(rows, (r) => r.aloneCents, "price alone", "prices alone"),
    ...(weeks ? [] : ["the delivery time"]),
    ...(total === undefined ? ["the total"] : []),
    ...(retainer === undefined ? ["the retainer"] : []),
    ...(plan ? [] : ["the payment plan"]),
    ...uncounted.map((n) => `how many prints session ${n} has`),
    ...(money.creditCents ? [`the ${formatDollars(money.creditCents)} credit, which this contract has no line for`] : []),
  ];
  const swaps = matched.flatMap(({ planned, real, swapped }, i) =>
    swapped ? [`Session ${i + 1} is ${real?.package}, not the bundle's ${planned?.package}.`] : [],
  );
  return {
    text,
    line: [
      `Still to fill in: ${toFill.join(", ")}.`,
      ...(swaps.length ? [...swaps, "Check the total."] : []),
      ...(addOns.length ? ["Check that the total covers the add-ons."] : []),
    ].join(" "),
  };
}
