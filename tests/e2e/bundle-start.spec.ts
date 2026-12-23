import { test, expect } from "@playwright/test";
import {
  bundleOffer,
  canStartBundle,
  packageBefore,
  startPlan,
  startRefusal,
  type StartingProject,
} from "../../src/lib/bundle-start";
import { bundleCatalog, type BundleId } from "../../src/lib/bundles";
import { CLIENT_STATUS_OPTIONS } from "../../src/lib/client-status";
import { services } from "../../src/lib/services-data";
import { listedName, todayListFor } from "../../src/lib/today-list";
import type { ServiceCategory } from "../../src/lib/types";

// What "Start a bundle" shows for a project and what starting one is told to
// write (src/lib/bundle-start.ts), as pure functions over the built-in
// catalog, and how a list of every client's projects then names its sessions
// (src/lib/today-list.ts). What the store then holds, the route's answers and the form itself
// are in bundle-booking.spec.ts.

const catalog = bundleCatalog(services);
const bundle = (id: BundleId) => {
  const found = catalog.offered.find((b) => b.id === id);
  if (!found) throw new Error(`The site doesn't offer ${id}.`);
  return found;
};

const PAPER = { url: "https://links.example.com/c", label: "Contract", uploadedBy: "julian" };
const project = (over: Partial<StartingProject> = {}): StartingProject => ({
  id: "p",
  serviceType: "maternity",
  status: "in-conversation",
  email: "avery@example.com",
  ...over,
});
const offerFor = (over: Partial<StartingProject> = {}, others: StartingProject[] = []) => {
  const offer = bundleOffer(project(over), catalog, others);
  if (!offer) throw new Error("No bundle is offered here.");
  return offer;
};
const choiceFor = (id: BundleId, over: Partial<StartingProject> = {}, others: StartingProject[] = []) => {
  const choice = offerFor(over, others).choices.find((c) => c.id === id);
  if (!choice) throw new Error(`${id} isn't in the menu.`);
  return choice;
};

test("a bundle starts from an open lead or a project at Booked, where one includes its service", () => {
  const from = CLIENT_STATUS_OPTIONS.map((o) => o.value).filter((status) => canStartBundle({ status, serviceType: "newborn" }));
  expect([...from].sort()).toEqual(["booked", "in-conversation", "new-inquiry", "proposal-sent", "responded"]);
  expect(canStartBundle({ serviceType: "newborn" })).toBe(true);
  for (const serviceType of ["weddings", "pet", "nonsense", undefined]) {
    expect(canStartBundle({ status: "in-conversation", serviceType }), String(serviceType)).toBe(false);
    expect(bundleOffer(project({ serviceType }), catalog, [])).toBeUndefined();
  }
  expect(bundleOffer(project({ status: "planning" }), catalog, [])).toBeUndefined();
  expect(bundleOffer(project({ status: "lost" }), catalog, [])).toBeUndefined();
});

test("with no client email, or Julian's own contract or invoice on it, it says what to do first and offers nothing", () => {
  const paper = "This project has its own contract or invoice. Turn it into a booking and move those first.";
  const cases: [Partial<StartingProject>, string | undefined][] = [
    [{}, undefined],
    [{ email: undefined }, "Add the client's email first."],
    [{ email: "  " }, "Add the client's email first."],
    [{ documents: [{ type: "contract", ...PAPER }] }, paper],
    [{ documents: [{ type: "invoice", ...PAPER }] }, paper],
    [{ documents: [{ type: "contract", ...PAPER, uploadedBy: "client" }] }, undefined],
    [{ documents: [{ type: "proposal", ...PAPER }] }, undefined],
  ];
  for (const [over, words] of cases) {
    expect(startRefusal(project(over)), JSON.stringify(over)).toBe(words);
    if (words) expect(bundleOffer(project(over), catalog, [])).toEqual({ refusal: words, choices: [], missing: [] });
  }
});

test("the menu holds the bundles with its service, the one its package names is picked, and one left out says why", () => {
  const names = (over: Partial<StartingProject>) => offerFor(over).choices.map((c) => c.name);
  expect(names({})).toEqual(["Maternity + Newborn", "Maternity + First Year"]);
  expect(names({ serviceType: "newborn" })).toEqual(["First Year Bundle", "Maternity + Newborn", "Maternity + First Year"]);
  expect(names({ serviceType: "engagements-couples" })).toEqual(["Proposal + Engagement"]);
  expect(names({ serviceType: "family-portraits" })).toEqual(["Family Twice a Year"]);
  expect(offerFor().named).toBeUndefined();
  expect(offerFor({ package: "Signature" }).named).toBeUndefined();
  expect(offerFor({ package: " maternity + newborn " }).named).toBe("maternity-newborn");
  // A bundle of another service's, typed by hand, isn't in this menu.
  expect(offerFor({ package: "Family Twice a Year" }).named).toBeUndefined();

  const hidden = bundleCatalog(services.map((s): ServiceCategory => (s.slug === "newborn" ? { ...s, hidden: true } : s)));
  const offer = bundleOffer(project({ package: "Maternity + Newborn" }), hidden, []);
  expect(offer?.choices).toEqual([]);
  expect(offer?.named).toBeUndefined();
  expect(offer?.missing).toEqual([
    expect.stringMatching(/^Maternity \+ Newborn isn't offered\. The .+ page is hidden\.$/),
    expect.stringMatching(/^Maternity \+ First Year isn't offered\. The .+ page is hidden\.$/),
  ]);
  // One of another service's bundles left out is no news here.
  expect(bundleOffer(project({ serviceType: "family-portraits" }), hidden, [])?.missing).toEqual([]);
});

test("a choice shows each session, the money, and what the client sees at once", () => {
  expect(choiceFor("maternity-newborn")).toEqual({
    id: "maternity-newborn",
    name: "Maternity + Newborn",
    rows: [
      { name: "Signature maternity session", mine: true },
      { name: "Newborn In-Home session", mine: false },
    ],
    money: "Total $1,200, in 2 payments of $600. The first is split into a $240 retainer and $360. Separately $1,300.",
    totalCents: 120_000,
    notes: [],
    sees: "The client will see 2 sessions, the total and 3 payments in the portal right away.",
    started: "Started. 2 sessions, $1,200: a $240 retainer, then $360 and $600.",
  });
  // Two alike are numbered, so each date has its own name.
  expect(choiceFor("family-twice-a-year", { serviceType: "family-portraits" }).rows.map((r) => r.name)).toEqual([
    "Signature family session (1)",
    "Signature family session (2)",
  ]);
  expect(choiceFor("maternity-first-year").sees).toBe(
    "The client will see 4 sessions, the total and 5 payments in the portal right away.",
  );
});

test("the project's own row has its day, or its date in words beside an empty field", () => {
  const row = (eventDate: string | undefined, id: BundleId = "maternity-newborn") => choiceFor(id, { eventDate }).rows;
  expect(row("2028-03-04")).toEqual([
    { name: "Signature maternity session", mine: true, day: "March 4, 2028" },
    { name: "Newborn In-Home session", mine: false },
  ]);
  expect(row("Fall 2027")[0]).toEqual({ name: "Signature maternity session", mine: true, words: "Fall 2027" });
  // The project isn't always the first session.
  expect(choiceFor("maternity-newborn", { serviceType: "newborn", eventDate: "2028-03-04" }).rows.map((r) => r.day)).toEqual([
    undefined,
    "March 4, 2028",
  ]);
  const essentials = choiceFor("proposal-engagement", { serviceType: "engagements-couples", package: "Essentials" });
  expect(essentials.rows.map((r) => r.mine)).toEqual([false, true]);
});

test("the notes: a partner on a surprise, their other project, a package it replaces, and add-ons it leaves out", () => {
  const couple = { serviceType: "engagements-couples", partnerEmail: "sam@example.com" };
  const surprise = "The partner on this project will see the booking's name and sessions in the portal.";
  expect(choiceFor("proposal-engagement", couple).notes).toEqual([surprise]);
  expect(choiceFor("proposal-engagement", { serviceType: "engagements-couples" }).notes).toEqual([]);
  expect(choiceFor("maternity-newborn", { partnerEmail: "sam@example.com" }).notes).toEqual([]);

  // Their other project: one of the bundle's other services, open, and with
  // the same people on it.
  const other = (over: Partial<StartingProject> = {}) => project({ id: "o", ...over });
  const newborn = { serviceType: "newborn" };
  expect(choiceFor("maternity-newborn", newborn, [project(newborn), other()]).notes).toEqual([
    "They also have a Maternity project. To use it, turn this into a booking, add that project, then set the package and total.",
  ]);
  for (const none of [
    other({ status: "archived" }),
    other({ status: "complete" }),
    other({ partnerEmail: "sam@example.com" }),
    other({ serviceType: "weddings" }),
    other({ serviceType: undefined }),
    // A second newborn has no place in a bundle with one.
    other(newborn),
  ]) {
    expect(choiceFor("maternity-newborn", newborn, [none]).notes, JSON.stringify(none)).toEqual([]);
  }

  const replaced = (id: BundleId, name: string) => choiceFor(id, { package: name }).notes;
  expect(replaced("maternity-newborn", "Premium")).toEqual(["Premium will be replaced by Maternity + Newborn."]);
  expect(replaced("maternity-first-year", "Maternity + Newborn")).toEqual([
    "Maternity + Newborn will be replaced by Maternity + First Year.",
  ]);
  for (const expected of ["Signature", "maternity + newborn", " "]) {
    expect(replaced("maternity-newborn", expected), expected).toEqual([]);
  }

  const wrap = { id: "a", name: "Hand-tied newborn wrap (yours to keep)", price: "$50" };
  expect(choiceFor("maternity-newborn", { ...newborn, addOns: [wrap] }).notes).toEqual([
    "The total leaves out this project's add-ons: Hand-tied newborn wrap (yours to keep), $50.",
  ]);
});

test("starting writes the bundle's name on the project, the other sessions at its status, and the payments", () => {
  const plan = startPlan(bundle("maternity-first-year"), project({ status: "booked", package: "Premium" }), [
    "2027-02-01",
    "2027-04-10",
    null,
    "2028-04-01",
  ]);
  expect(plan).toEqual({
    project: { package: "Maternity + First Year", eventDate: "2027-02-01" },
    sessions: [
      { serviceType: "newborn", includedIn: "Maternity + First Year", eventDate: "2027-04-10", status: "booked" },
      { serviceType: "newborn", includedIn: "Maternity + First Year", projectName: "6-month sitter session", status: "booked" },
      {
        serviceType: "newborn",
        includedIn: "Maternity + First Year",
        eventDate: "2028-04-01",
        projectName: "1-year cake smash",
        status: "booked",
      },
    ],
    totalCents: 180_000,
    payments: [
      { kind: "retainer", label: "Retainer", amountCents: 36_000 },
      { kind: "payment", label: "First payment", amountCents: 9_000, dueAt: "2027-02-01" },
      { kind: "payment", label: "Second payment", amountCents: 45_000, dueAt: "2027-04-10" },
      { kind: "payment", label: "Third payment", amountCents: 45_000 },
      { kind: "payment", label: "Fourth payment", amountCents: 45_000 },
    ],
  });
  for (const b of catalog.offered) {
    const { sessions, payments, totalCents } = startPlan(b, project({ serviceType: b.services[0] }), []);
    expect(sessions, b.name).toHaveLength(b.sessions.length - 1);
    expect(totalCents, b.name).toBe(b.priceCents);
    expect(payments.reduce((sum, p) => sum + p.amountCents, 0), b.name).toBe(b.priceCents);
  }
});

test("a New inquiry's added sessions start In conversation, and any other lead's where it stands", () => {
  const added = (status?: string) => startPlan(bundle("maternity-newborn"), project({ status }), []).sessions.map((s) => s.status);
  expect(added("new-inquiry")).toEqual(["in-conversation"]);
  expect(added(undefined)).toEqual(["in-conversation"]);
  for (const status of ["responded", "in-conversation", "proposal-sent", "booked"]) expect(added(status)).toEqual([status]);
});

test("a day the project has stays and its payment goes by it; words stay unless a day is picked", () => {
  const started = (eventDate: string | undefined, days: (string | null)[]) => {
    const plan = startPlan(bundle("maternity-newborn"), project({ eventDate }), days);
    return { saved: plan.project.eventDate, due: plan.payments.map((p) => p.dueAt) };
  };
  expect(started("2027-05-01", ["2027-01-01", "2027-08-01"])).toEqual({
    saved: undefined,
    due: [undefined, "2027-05-01", "2027-08-01"],
  });
  expect(started("Fall 2027", [null, null])).toEqual({ saved: undefined, due: [undefined, undefined, undefined] });
  expect(started("Fall 2027", ["2027-10-02", null])).toEqual({ saved: "2027-10-02", due: [undefined, "2027-10-02", undefined] });
  // A later session's day alone, or days out of order, leave the later ones
  // with none.
  expect(started(undefined, [null, "2027-08-01"]).due).toEqual([undefined, undefined, undefined]);
  expect(started("2027-09-01", [null, "2027-08-01"]).due).toEqual([undefined, "2027-09-01", undefined]);
});

test("a project is named only when it has no name and its session needs one", () => {
  const of = (over: Partial<StartingProject>) =>
    startPlan(bundle("proposal-engagement"), project({ serviceType: "engagements-couples", ...over }), []);
  const proposal = of({ package: "Surprise Proposal" });
  expect(proposal.project.projectName).toBe("Surprise proposal");
  expect(proposal.sessions.map((s) => s.projectName)).toEqual([undefined]);
  expect(of({ projectName: "Lane proposal" }).project.projectName).toBeUndefined();
  // Essentials is the engagement session, so the proposal is the one added.
  const engagement = of({ package: "Essentials" });
  expect(engagement.project.projectName).toBeUndefined();
  expect(engagement.sessions.map((s) => s.projectName)).toEqual(["Surprise proposal"]);
  expect(startPlan(bundle("family-twice-a-year"), project({ serviceType: "family-portraits" }), []).sessions).toEqual([
    { serviceType: "family-portraits", includedIn: "Family Twice a Year", status: "in-conversation" },
  ]);
});

test("the log names a package the project gave up, and nothing when it had none or the bundle's own name", () => {
  const before = (name?: string) => packageBefore(bundle("maternity-newborn"), project({ package: name }));
  expect(before("Premium")).toBe("Premium");
  expect(before("Signature")).toBe("Signature");
  for (const none of [undefined, " ", "Maternity + Newborn", "maternity + newborn "]) expect(before(none)).toBeUndefined();
});

test("a list of projects adds the client's name to one a bundle gave, and to no other", () => {
  const listed = (projectName?: string, clientName?: string) => listedName({ projectName, clientName, serviceType: "newborn" });
  expect(listed("6-month sitter session", " Avery Lane ")).toBe("6-month sitter session · Avery Lane");
  expect(listed("Surprise proposal", "Avery Lane")).toBe("Surprise proposal · Avery Lane");
  expect(listed("6-month sitter session")).toBe("6-month sitter session");
  expect(listed("Lane newborn", "Avery Lane")).toBe("Lane newborn");
  // The name the site makes up has theirs already.
  expect(listed(undefined, "Avery Lane")).not.toContain(" · ");

  // Today, and the morning email with it, names a session's rows the same way.
  const due = {
    id: "a",
    projectName: "6-month sitter session",
    clientName: "Avery Lane",
    serviceType: "newborn",
    status: "in-conversation",
    createdAt: "2027-01-05T17:00:00Z",
    followUpAt: "2027-02-01",
  } as Parameters<typeof todayListFor>[0][number];
  const rows = todayListFor([due], services, "2027-02-01");
  expect(rows.map((r) => r.projectName)).toEqual(["6-month sitter session · Avery Lane"]);
});
