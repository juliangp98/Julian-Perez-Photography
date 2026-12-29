import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { answerChanges } from "../../src/lib/answer-changes";
import { bundleById } from "../../src/lib/bundles";
import type { FormOpening } from "../../src/lib/form-key";
import type { AnswerChange, Answers } from "../../src/lib/questionnaire-merge";
import { getQuestionnaire } from "../../src/lib/questionnaires";
import { SURPRISE_TIP } from "../../src/lib/what-to-wear";
import type { LandForms, Step } from "./support/land-forms";
import { without } from "./support/questionnaire";

// Which project the inquiry form and the questionnaire land on where a
// surprise is in question: one an inquiry names, and one whose check can't be
// read, which the test store can't be made to do. What becomes of a
// questionnaire sent twice, on a project and on a booking, and of one sent to
// a project that has answers: what stays, what changes, and who is shown what.
// What a surprise's link opens with, what it can't change, and who a
// thank-you or an email tells of it. What a booked
// project keeps whatever a form gives, what Accept changes there, as the held
// panel lists it first, and what the owner's alert and an email draft are told
// of the date.
// Run without a browser or server, over projects made up here
// (support/land-forms.ts). What the site's own routes do with a surprise is in
// surprise-access.spec.ts, and with a repeat, the alert and the plan PDF in
// questionnaire-api.spec.ts. The joining itself is in
// questionnaire-merge.spec.ts.

type Answer = {
  id: string;
  messageStored?: boolean;
  existed?: boolean;
  outcome?: string;
  trusted?: { by: string };
  waiting?: boolean;
  otherWaiting?: boolean;
  unlistedPdf?: string;
  replacedPdf?: string;
  session?: { id: string; name: string };
  refused?: "problem" | "changed" | "signed-out" | "email";
  problem?: string;
  joined?: {
    saved: Answers;
    read: Answers;
    theirs: boolean;
    had?: { at?: string; changes: AnswerChange[]; cleared: string[]; details: boolean; repeat: boolean };
  };
  clearedHeld?: { at: string; pdf?: string };
  stillHeld?: { at: string };
  replaced?: string[];
  unapplied?: string[];
  kept?: string[];
  dateSet?: string;
  mayTell?: boolean;
};
type Landed = {
  answers: Answer[];
  asked: number[];
  drawn: { url: string; read: Answers }[];
  rows: Record<string, unknown>[];
};

async function land(input: LandForms): Promise<Landed> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/land-forms.ts", JSON.stringify(input)],
    { timeout: 30_000 },
  );
  return JSON.parse(stdout);
}

const BUNDLE = bundleById("proposal-engagement")!;
const AVERY = "avery@example.com";
const SAM = "sam@example.com";
const idOf = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const lead = (n: number, columns: Record<string, unknown> = {}) => ({
  id: idOf(n),
  email: AVERY,
  client_name: "Avery Lane",
  service_type: "engagements-couples",
  status: "new-inquiry",
  inquiry_message: "Our first note to you.",
  created_at: `2028-01-0${n}T12:00:00Z`,
  ...columns,
});
// A form as it came through project `n`'s own link.
const through = (n: number) => ({ projectId: idOf(n), trust: { keyFor: idOf(n) } });

test.describe("an inquiry about Proposal + Engagement", () => {
  const about = (input: Record<string, unknown> = {}): LandForms["submits"][number] => ({
    form: "inquiry",
    bundle: BUNDLE.id,
    input: { name: "Avery Lane", email: AVERY, service: "engagements-couples", message: "Could we do both?", ...input },
  });

  test("starts its own project, once, when the one it came to wouldn't say it's a surprise", async () => {
    const cases = {
      "without the link": { row: lead(1), input: {} },
      "through the link of one with a package": { row: lead(1, { package: "Essentials" }), input: through(1) },
      "through the link of one with a partner": { row: lead(1, { partner_email: SAM }), input: through(1) },
      "through the link of one at Booked": { row: lead(1, { status: "booked" }), input: through(1) },
    };
    for (const [name, { row, input }] of Object.entries(cases)) {
      const { answers, rows } = await land({ rows: [row], submits: [about(input), about(input)] });
      expect(rows, name).toHaveLength(2);
      expect(rows[0], name).toEqual(row);
      expect(rows[1], name).toMatchObject({ email: AVERY, package: BUNDLE.name, inquiry_message: "Could we do both?" });
      expect(answers, name).toMatchObject([
        { id: rows[1].id, existed: false },
        { id: rows[1].id, existed: true, messageStored: true },
      ]);
    }
  });

  test("lands on a lead that takes the bundle now, and on a surprise already", async () => {
    const taken = await land({ rows: [lead(1)], submits: [about(through(1))] });
    expect(taken.rows).toHaveLength(1);
    expect(taken.rows[0].package).toBe(BUNDLE.name);
    expect(taken.answers[0]).toMatchObject({ id: idOf(1), trusted: { by: "key" } });

    const surprise = lead(1, { package: "Surprise Proposal", partner_email: SAM });
    const known = await land({ rows: [surprise], submits: [about()] });
    expect(known.rows).toHaveLength(1);
    expect(known.answers[0]).toMatchObject({ id: idOf(1), existed: true, messageStored: false });
  });

  test("never lands beside a partner while the check can't be read, and asks it once for every project", async () => {
    const unread = await land({ rows: [lead(1, { partner_email: SAM })], failing: 99, submits: [about(through(1))] });
    expect(unread.rows).toHaveLength(2);
    expect(unread.rows[0].package).toBeUndefined();

    const several = await land({ rows: [lead(1), lead(2), lead(3)], submits: [about()] });
    expect(several.asked).toEqual([3]);
  });
});

test.describe("a partner's form through the project's link", () => {
  const wedding = lead(1, { service_type: "weddings", package: "Classic", partner_email: SAM, partner_name: "Sam Lane" });
  const surprise = lead(1, { package: "Surprise Proposal", partner_email: SAM, partner_name: "Sam Lane" });
  const inquiry = (service: string): LandForms["submits"][number] => ({
    form: "inquiry",
    input: { name: "Sam Lane", email: SAM, service, message: "Is June open?", ...through(1) },
  });
  const answers = (service: string, email = SAM): LandForms["submits"][number] => ({
    form: "questionnaire",
    input: { name: "Sam Lane", email, service, answers: { vibe: "Relaxed" }, ...through(1) },
  });

  test("is trusted on an ordinary project, also when the check is read on its second try", async () => {
    for (const failing of [0, 1]) {
      const { answers: got, rows } = await land({ rows: [wedding], failing, submits: [answers("weddings")] });
      expect(rows, String(failing)).toHaveLength(1);
      expect(got[0], String(failing)).toMatchObject({ id: idOf(1), outcome: "applied", trusted: { by: "key" } });
    }
  });

  test("is held on that project, not made into a second one, when the check can't be read", async () => {
    const form = await land({ rows: [wedding], failing: 99, submits: [answers("weddings")] });
    expect(form.rows).toEqual([
      {
        ...wedding,
        questionnaire_pending: JSON.stringify({ vibe: "Relaxed" }),
        questionnaire_pending_at: expect.any(String),
        questionnaire_pending_service: "weddings",
        questionnaire_pending_pdf: null,
        updated_at: expect.any(String),
      },
    ]);
    expect(form.answers[0]).toMatchObject({ id: idOf(1), outcome: "held" });
    expect(form.answers[0].trusted).toBeUndefined();

    // The inquiry route holds a message its project doesn't.
    const asked = await land({ rows: [wedding], failing: 99, submits: [inquiry("weddings")] });
    expect(asked.rows).toEqual([wedding]);
    expect(asked.answers).toEqual([{ id: idOf(1), messageStored: false, existed: true, others: [] }]);
  });

  test("changes nothing for the client, who is trusted whether or not the check can be read", async () => {
    const { answers: got, rows } = await land({ rows: [wedding], failing: 99, submits: [answers("weddings", AVERY)] });
    expect(rows).toHaveLength(1);
    expect(got[0]).toMatchObject({ outcome: "applied", trusted: { by: "key" } });
  });

  test("starts a project of their own on a surprise", async () => {
    const { rows } = await land({
      rows: [surprise],
      submits: [inquiry("engagements-couples"), answers("engagements-couples")],
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(surprise);
    expect(rows[1]).toMatchObject({ email: SAM, inquiry_message: "Is June open?" });
  });
});

// The same answers again are never held twice, and never go to a booking's
// next session. Different ones still are, and do.
test.describe("a questionnaire sent twice", () => {
  const BOOKING = "00000000-0000-4000-8000-0000000000b1";
  const RELAXED = { email: AVERY, vibe: "Relaxed" };
  const pdf = (n: number) => `https://none.private.blob.vercel-storage.com/plans/${n}.pdf`;
  // The answers sent `n`th, with a plan PDF of their own.
  const answers = (n: number, said: Record<string, string> = RELAXED, input: Record<string, unknown> = {}) =>
    ({
      form: "questionnaire",
      input: {
        name: "Avery Lane",
        email: AVERY,
        service: "engagements-couples",
        answers: said,
        pdf: { label: "Plan", url: pdf(n) },
        ...input,
      },
    }) satisfies LandForms["submits"][number];
  const has = (said: Record<string, string>) => ({ questionnaire_snapshot: JSON.stringify(said) });

  test("without the link starts one project and changes nothing on it again", async () => {
    const { answers: got, rows } = await land({ rows: [], submits: [answers(1), answers(2)] });
    expect(rows).toHaveLength(1);
    expect(got).toMatchObject([{ outcome: "applied" }, { id: got[0].id, outcome: "already", unlistedPdf: pdf(2) }]);
    expect(got[1].trusted).toBeUndefined();
    expect((rows[0].documents as { url: string }[]).map((d) => d.url)).toEqual([pdf(1)]);
    expect(rows[0].questionnaire_pending).toBeUndefined();
  });

  test("without the link is held once on a project with other answers, and different ones replace it", async () => {
    const { answers: got, rows } = await land({
      rows: [lead(1, has({ vibe: "Formal" }))],
      submits: [answers(1), answers(2), answers(3, { ...RELAXED, vibe: "Playful" })],
    });
    expect(got).toMatchObject([
      { outcome: "held" },
      { outcome: "held", waiting: true, unlistedPdf: pdf(2) },
      { outcome: "held", replacedPdf: pdf(1) },
    ]);
    expect(got[0].waiting).toBeUndefined();
    expect(got[2].waiting).toBeUndefined();
    expect(rows[0]).toMatchObject({ ...has({ vibe: "Formal" }), questionnaire_pending_pdf: pdf(3) });
  });

  test("a set that has grown since still has them, and one held for another service doesn't", async () => {
    const grown = await land({ rows: [lead(1, has({ ...RELAXED, music: "Jazz" }))], submits: [answers(1)] });
    expect(grown.answers[0]).toMatchObject({ outcome: "already" });

    const other = { questionnaire_pending: JSON.stringify(RELAXED), questionnaire_pending_service: "weddings" };
    const held = await land({ rows: [lead(1, { ...has({ vibe: "Formal" }), ...other })], submits: [answers(1)] });
    expect(held.answers[0]).toMatchObject({ outcome: "held" });
    expect(held.answers[0].waiting).toBeUndefined();
  });

  test("the project's own again leave a different set waiting, and say so; not when what waits is the same", async () => {
    const PLAYFUL = { ...RELAXED, vibe: "Playful" };
    const changed = await land({ rows: [lead(1, has(RELAXED))], submits: [answers(1, PLAYFUL), answers(2)] });
    expect(changed.answers).toMatchObject([
      { outcome: "held" },
      { outcome: "already", otherWaiting: true, unlistedPdf: pdf(2) },
    ]);
    expect(changed.answers[0].otherWaiting).toBeUndefined();
    expect(changed.answers[1].waiting).toBeUndefined();
    expect(changed.rows[0]).toMatchObject({
      ...has(RELAXED),
      questionnaire_pending: JSON.stringify(PLAYFUL),
      questionnaire_pending_pdf: pdf(1),
    });

    const held = (said: Record<string, string>) => ({ ...has(RELAXED), questionnaire_pending: JSON.stringify(said) });
    for (const [said, other] of [
      [RELAXED, undefined],
      // Holding one more, it's a different set.
      [{ ...RELAXED, music: "Jazz" }, true],
    ] as const) {
      const { answers: got } = await land({ rows: [lead(1, held(said))], submits: [answers(1)] });
      expect(got[0], JSON.stringify(said)).toMatchObject({ outcome: "already" });
      expect(got[0].otherWaiting, JSON.stringify(said)).toBe(other);
    }
  });

  test("with the link is applied again, its plan PDF listed once", async () => {
    const { answers: got, rows } = await land({
      rows: [lead(1)],
      submits: [
        answers(1, RELAXED, through(1)),
        answers(2, RELAXED, through(1)),
        answers(3, RELAXED, through(1)),
        answers(4, { ...RELAXED, vibe: "Playful" }, through(1)),
      ],
    });
    expect(got.map((a) => [a.outcome, a.unlistedPdf])).toEqual([
      ["applied", undefined],
      ["applied", pdf(2)],
      ["applied", pdf(3)],
      ["applied", undefined],
    ]);
    expect((rows[0].documents as { url: string }[]).map((d) => d.url)).toEqual([pdf(1), pdf(4)]);
  });

  test("with the link lists its plan PDF when the one there is older than the answers", async () => {
    // Its own PDF couldn't be stored the first time, so the one listed is of
    // the answers before.
    const old = { id: "d1", label: "Plan", type: "questionnaire-pdf", url: pdf(9), uploadedAt: "2028-01-02T12:00:00Z" };
    const row = lead(1, { ...has(RELAXED), questionnaire_at: "2028-01-03T12:00:00Z", documents: [old] });
    const { answers: got, rows } = await land({ rows: [row], submits: [answers(1, RELAXED, through(1))] });
    expect(got[0].unlistedPdf).toBeUndefined();
    expect((rows[0].documents as { url: string }[]).map((d) => d.url)).toEqual([pdf(9), pdf(1)]);
  });

  const session = (n: number, columns: Record<string, unknown> = {}) => lead(n, { bundle_id: BOOKING, status: "booked", ...columns });
  const bookings = [{ id: BOOKING, label: "Avery's booking" }];

  test("on a booking of two is held on one session, and different answers go to the next", async () => {
    const { answers: got, rows } = await land({
      rows: [session(1), session(2)],
      bookings,
      submits: [answers(1), answers(2), answers(3, { ...RELAXED, vibe: "Playful" })],
    });
    expect(got).toMatchObject([
      { outcome: "held" },
      { id: got[0].id, outcome: "held", waiting: true, unlistedPdf: pdf(2), session: { id: got[0].id } },
      { outcome: "held" },
    ]);
    expect(got[2].id).not.toBe(got[0].id);
    expect(rows.map((r) => r.questionnaire_pending_pdf).sort()).toEqual([pdf(1), pdf(3)]);
  });

  test("on a booking whose session has them goes nowhere, signed in or not", async () => {
    const rows = [session(1), session(2, has(RELAXED))];
    const signedIn = { trust: { sessionEmail: AVERY } };
    const { answers: got, rows: after } = await land({
      rows,
      bookings,
      submits: [answers(1), answers(2, RELAXED, signedIn)],
    });
    expect(got).toMatchObject([
      { id: idOf(2), outcome: "already", unlistedPdf: pdf(1), session: { id: idOf(2) } },
      { id: idOf(2), outcome: "already", trusted: { by: "session" } },
    ]);
    expect(got[0].trusted).toBeUndefined();
    expect(got.map((a) => a.otherWaiting)).toEqual([undefined, undefined]);
    expect(after).toEqual(rows);
  });

  test("on a booking says a different set waits only when it's on the session that has them", async () => {
    const waits = { questionnaire_pending: JSON.stringify({ ...RELAXED, vibe: "Playful" }) };
    for (const [rows, other] of [
      [[session(1), session(2, { ...has(RELAXED), ...waits })], true],
      [[session(1, waits), session(2, has(RELAXED))], undefined],
    ] as const) {
      const { answers: got, rows: after } = await land({ rows: [...rows], bookings, submits: [answers(1)] });
      expect(got[0]).toMatchObject({ id: idOf(2), outcome: "already", session: { id: idOf(2) } });
      expect(got[0].otherWaiting).toBe(other);
      expect(after).toEqual(rows);
    }
  });
});

const FILES = "https://none.private.blob.vercel-storage.com/questionnaires/weddings";
const files = (...names: string[]) =>
  JSON.stringify(names.map((name) => ({ url: `${FILES}/${name}`, name, size: 10 })));
const plan = (n: number) => ({ label: "Wedding day plan", url: `https://none.private.blob.vercel-storage.com/plans/${n}.pdf` });

// A wedding's answers, every question it asks answered.
const WEDDING: Answers = {
  fullName: "Avery Lane",
  email: AVERY,
  phone: "555-0100",
  partnerFullName: "Sam Lane",
  bookingStatus: "I'm already booked, let's plan",
  package: "Essentials",
  eventDate: "2028-06-12",
  stylePreference: "Classic / posed: directed portraits",
  gettingReady: "Yes",
  gettingReadyAddress: "12 Hidden Lane",
  essentialsSecondShooter: "No",
  firstLook: ["First look (with each other)"],
  weddingParty: "Four each",
  familyPortraitsPlanned: "Minimal: just immediate family",
  venueName: "Quiet Hall",
  venueAddress: "1 Quiet Road",
  ceremonyIndoorOutdoor: "Indoor",
  ceremonyStartTime: "16:00",
  ceremonyType: "Civil",
  expectedCeremonyLength: "Standard: 30–45 minutes",
  ceremonyRestrictions: "Nothing to add",
  receptionVenue: "Quiet Hall, upstairs",
  guestCount: "90",
  sunsetPortraits: "No thanks",
  formalExit: "No, we'll just slip away quietly",
  vendorMeals: "Yes",
  bookedVendors: ["DJ / band"],
  djInfo: "Harbor Sound",
  photoStartTime: "13:00",
  gettingReadyTime: "11:00",
  sharingConsent: "Yes, share anywhere (website, social, blog, vendor features)",
  inspirationFiles: files("arch.jpg", "table.jpg"),
};
// A surprise proposal's, from a form that didn't ask for the package.
const PROPOSAL: Answers = {
  fullName: "Avery Lane",
  email: AVERY,
  phone: "555-0100",
  bookingStatus: "I'm already booked, let's plan",
  eventDate: "2028-06-12",
  partnerFullName: "Sam Lane",
  relationshipLength: "Six years",
  vibe: "Warm documentary",
  proposalDate: "2028-06-12",
  proposalTimeOfDay: "18:00",
  proposalLocation: "By the water",
  proposalArrival: "Walking (we'll just show up)",
  proposalHidingPlan: "Behind the trees",
  proposalSignal: "A wave",
  proposalAfterPlan: "Dinner",
  proposalBackupPlan: "Indoors",
};
const CAME = "2026-06-01T15:00:00.000Z";
const HELD_AT = "2026-06-03T15:00:00.000Z";
const project = (columns: Record<string, unknown> = {}) =>
  lead(1, {
    service_type: "weddings",
    phone: "555-0100",
    partner_email: SAM,
    partner_name: "Sam Lane",
    package: "Essentials",
    event_date: "2028-06-12",
    guest_count: 90,
    questionnaire_snapshot: JSON.stringify(WEDDING),
    questionnaire_at: CAME,
    updated_at: CAME,
    ...columns,
  });
const holding = (set: Answers, service = "weddings", pdf: string | null = plan(8).url) => ({
  questionnaire_pending: JSON.stringify(set),
  questionnaire_pending_service: service,
  questionnaire_pending_at: HELD_AT,
  questionnaire_pending_pdf: pdf,
});
const savedOn = (row: Record<string, unknown>): Answers => JSON.parse(String(row.questionnaire_snapshot));
const plansOn = (row: Record<string, unknown>) => ((row.documents as { url: string }[] | undefined) ?? []).map((d) => d.url);
const notesOn = (row: Record<string, unknown>) =>
  ((row.status_history as { note?: string }[] | undefined) ?? []).map((e) => e.note);

// The two ways the project's own form comes: opened by its client or partner
// signed in, or from the emailed link alone.
const SIGNED = { session: AVERY };
const LINK = { link: true };
type Way = { link?: boolean; session?: string };
const open = (way: Way, as = "a", service = "weddings"): Step => ({ form: "open", as, service, projectId: idOf(1), ...way });
const send = (edits: Answers, way: Way = SIGNED, n = 1, as = "a", before?: string[]): Step => ({
  form: "send",
  as,
  edits,
  session: way.session,
  before,
  pdf: plan(n),
});
const accept = (n: number, more: Partial<Extract<Step, { form: "accept" }>> = {}): Step => ({
  form: "accept",
  id: idOf(1),
  pdf: plan(n),
  ...more,
});
const opening = (landed: Landed, n = 0) => landed.answers[n] as unknown as FormOpening;
const both = Object.entries({ "signed in": SIGNED, "from the emailed link": LINK });

test.describe("a questionnaire on a project that has answers", () => {
  for (const [name, way] of both) {
    test(`${name}: one answer changed, and the rest stay`, async () => {
      const { answers: got, rows, drawn } = await land({
        rows: [project()],
        submits: [open(way), send({ weddingParty: "Five each" }, way)],
      });
      const now = { ...WEDDING, weddingParty: "Five each" };
      expect(savedOn(rows[0])).toEqual(now);
      expect(rows[0].questionnaire_at).not.toBe(CAME);
      expect(got[1].joined).toMatchObject({
        saved: now,
        theirs: true,
        had: { at: CAME, changes: [{ id: "weddingParty", was: "Four each", now: "Five each" }], repeat: false },
      });
      // The plan PDF is of them all, and it's the one listed.
      expect(drawn).toEqual([{ url: plan(1).url, read: now }]);
      expect(plansOn(rows[0])).toEqual([plan(1).url]);
      expect(got[1].replaced).toBeUndefined();
    });

    test(`${name}: an answer changed takes the questions that followed from it`, async () => {
      const { answers: got, rows, drawn } = await land({
        rows: [project()],
        submits: [open(way), send({ gettingReady: "No" }, way)],
      });
      const rest = without(WEDDING, "gettingReadyAddress", "gettingReadyTime");
      expect(savedOn(rows[0])).toEqual({ ...rest, gettingReady: "No" });
      expect(got[1].joined!.had!.changes).toEqual([
        { id: "gettingReady", was: "Yes", now: "No" },
        { id: "gettingReadyAddress", was: "12 Hidden Lane" },
        { id: "gettingReadyTime", was: "11:00" },
      ]);
      expect(drawn[0].read.gettingReadyAddress).toBeUndefined();
    });

    test(`${name}: nothing changed writes nothing, and lists a plan PDF only when there's none as new`, async () => {
      const listed = { id: "d1", ...plan(9), type: "questionnaire-pdf", uploadedAt: "2026-06-01T15:00:05.000Z" };
      for (const documents of [[listed], []]) {
        const row: Record<string, unknown> = project({ documents });
        const { answers: got, rows } = await land({ rows: [row], submits: [open(way), send({}, way)] });
        expect(got[1]).toMatchObject({ outcome: "applied", joined: { had: { changes: [], repeat: false } } });
        expect(got[1].unlistedPdf).toBe(documents.length ? plan(1).url : undefined);
        const { documents: after, ...columns } = rows[0];
        expect({ ...columns, documents, updated_at: CAME }).toEqual(row);
        expect((after as { url: string }[]).map((d) => d.url)).toEqual([documents.length ? plan(9).url : plan(1).url]);
      }
      const booked = await land({ rows: [project({ status: "booked" })], submits: [open(way), send({}, way)] });
      expect(booked.rows[0]).toMatchObject({ status: "planning", questionnaire_at: CAME });
    });

    test(`${name}: an answer whose choice was reworded is asked again`, async () => {
      const reworded = project({ questionnaire_snapshot: JSON.stringify({ ...WEDDING, stylePreference: "Mostly candid" }) });
      const { answers: got, rows, drawn } = await land({
        rows: [reworded],
        submits: [open(way), send({ weddingParty: "Five each" }, way), send({ stylePreference: "Other" }, way, 2)],
      });
      expect(got[1]).toEqual({
        refused: "problem",
        problem: "Missing required field: Which style speaks to you most?",
      });
      expect(got[2]).toMatchObject({ outcome: "applied" });
      expect(savedOn(rows[0])).toEqual({ ...WEDDING, stylePreference: "Other" });
      expect(drawn).toHaveLength(1);
    });
  }

  test("the emailed link is told which questions are answered, and none of the answers", async () => {
    const landed = await land({ rows: [project()], submits: [open(LINK), open({})] });
    const link = opening(landed);
    expect(link.earlier).toMatchObject({ by: "link", at: CAME });
    expect(link.key).toBeTruthy();
    // Its own details are the project's, not the answers'.
    expect(Object.keys(link.details).sort()).toEqual(
      ["email", "eventDate", "fullName", "guestCount", "partnerFullName", "phone"].sort(),
    );
    const told = JSON.stringify(link);
    for (const [id, answer] of Object.entries(WEDDING)) {
      if (Object.hasOwn(link.details, id)) continue;
      for (const said of [answer].flat()) expect(told, id).not.toContain(JSON.stringify(said));
    }
    // Without the key or a sign-in, nothing says there are any.
    expect(opening(landed, 1)).toEqual({ details: {}, createdAt: "2028-01-01T12:00:00Z", booking: null, answered: [] });
  });

  test("the client and the partner signed in open with them, a stranger and a surprise's partner don't", async () => {
    const landed = await land({
      rows: [project()],
      submits: [open(SIGNED), open({ session: SAM }), open({ session: "stranger@example.com" })],
    });
    for (const n of [0, 1]) {
      expect(opening(landed, n).earlier, String(n)).toMatchObject({ by: "signed-in", at: CAME, answers: WEDDING, wrote: {} });
    }
    expect(opening(landed, 2)).toEqual({ details: {}, createdAt: "2028-01-01T12:00:00Z", booking: null, answered: [] });

    const surprise = lead(1, {
      package: "Surprise Proposal",
      partner_email: SAM,
      questionnaire_snapshot: JSON.stringify({ email: AVERY, proposalLocation: "By the water" }),
    });
    const service = "engagements-couples";
    const hidden = await land({
      rows: [surprise],
      submits: [open({ session: SAM }, "a", service), open({ session: SAM, ...LINK }, "b", service)],
    });
    expect(opening(hidden).earlier).toBeUndefined();
    expect(opening(hidden).key).toBeUndefined();
    expect(opening(hidden, 1).earlier).toEqual({ by: "short" });
    expect(JSON.stringify(hidden.answers)).not.toContain("By the water");
  });

  test("one cleared goes when they saw it, and stays when they didn't", async () => {
    const signedIn = await land({ rows: [project()], submits: [open(SIGNED), send({ gettingReadyAddress: "" })] });
    expect(savedOn(signedIn.rows[0])).toEqual(without(WEDDING, "gettingReadyAddress"));
    expect(signedIn.answers[1].joined!.had).toMatchObject({
      changes: [{ id: "gettingReadyAddress", was: "12 Hidden Lane" }],
      cleared: ["gettingReadyAddress"],
    });

    const linked = await land({ rows: [project()], submits: [open(LINK), send({ gettingReadyAddress: "" }, LINK)] });
    expect(savedOn(linked.rows[0])).toEqual(WEDDING);
    expect(linked.rows[0].questionnaire_at).toBe(CAME);
  });

  test("a cleared date, partner, guest count or package never blanks the project's own", async () => {
    const { answers: got, rows } = await land({
      rows: [project()],
      submits: [
        {
          form: "questionnaire",
          input: {
            email: AVERY,
            service: "weddings",
            answers: { email: AVERY },
            projectId: idOf(1),
            trust: { keyFor: idOf(1), sessionEmail: AVERY },
            changed: ["eventDate", "partnerFullName", "guestCount", "package"],
            opened: { ids: Object.keys(WEDDING), seen: "x" },
          },
        },
      ],
    });
    // What it opened with isn't what's there, so it changes nothing.
    expect(got[0]).toEqual({ refused: "changed" });
    expect(rows[0]).toEqual(project());

    const seen = await land({ rows: [project()], submits: [open(SIGNED), send({ guestCount: "", receptionVenue: "The barn" })] });
    expect(seen.answers[1]).toEqual({ refused: "problem", problem: "Missing required field: Approximate guest count" });
    expect(seen.rows[0]).toEqual(project());
  });

  test("a file taken off goes when they saw it, and one added to the link's joins the ones there", async () => {
    const kept = await land({
      rows: [project()],
      submits: [open(SIGNED), send({ inspirationFiles: files("table.jpg"), bookedVendors: ["Florist"], floristInfo: "Fern" })],
    });
    expect(savedOn(kept.rows[0])).toMatchObject({
      inspirationFiles: files("table.jpg"),
      bookedVendors: ["Florist"],
      floristInfo: "Fern",
    });
    expect(savedOn(kept.rows[0]).djInfo).toBeUndefined();

    const added = await land({
      rows: [project()],
      submits: [open(LINK), send({ inspirationFiles: files("cake.jpg"), bookedVendors: ["Florist"], floristInfo: "Fern" }, LINK)],
    });
    expect(savedOn(added.rows[0])).toEqual({
      ...WEDDING,
      inspirationFiles: files("arch.jpg", "table.jpg", "cake.jpg"),
      bookedVendors: ["DJ / band", "Florist"],
      floristInfo: "Fern",
    });
  });

  test("two people at once: the second is told to reload, and nothing of theirs is written", async () => {
    const { answers: got, rows, drawn } = await land({
      rows: [project()],
      submits: [
        open(SIGNED, "client"),
        open({ session: SAM }, "partner"),
        send({ weddingParty: "Five each" }, { session: SAM }, 1, "partner"),
        send({ venueName: "Oak Barn" }, SIGNED, 2, "client"),
      ],
    });
    expect(got[2]).toMatchObject({ outcome: "applied" });
    expect(got[3]).toEqual({ refused: "changed" });
    expect(savedOn(rows[0])).toEqual({ ...WEDDING, weddingParty: "Five each" });
    expect(plansOn(rows[0])).toEqual([plan(1).url]);
    expect(drawn).toHaveLength(1);
  });

  test("the emailed link is never refused: it adds to the newest", async () => {
    const { answers: got, rows } = await land({
      rows: [project()],
      submits: [
        open(LINK, "old"),
        open(SIGNED),
        send({ weddingParty: "Five each" }),
        send({ venueName: "Oak Barn" }, LINK, 2, "old"),
      ],
    });
    expect(got[3]).toMatchObject({ outcome: "applied" });
    expect(savedOn(rows[0])).toEqual({ ...WEDDING, weddingParty: "Five each", venueName: "Oak Barn" });
  });

  test("the same form sent again is a repeat, not a change by someone else, and is told as one", async () => {
    const edits = { weddingParty: "Five each", gettingReadyAddress: "" };
    const { answers: got, rows } = await land({
      rows: [project()],
      submits: [open(SIGNED), send(edits), send(edits, SIGNED, 2)],
    });
    expect(got[1].joined!.had).toMatchObject({ repeat: false });
    expect(got[2]).toMatchObject({
      outcome: "applied",
      joined: { had: { changes: [], repeat: true } },
      unlistedPdf: plan(2).url,
    });
    expect(plansOn(rows[0])).toEqual([plan(1).url]);

    // So is an answer cleared and sent again past a reload, which opens
    // without it.
    const cleared = ["gettingReadyAddress"];
    const reloaded = await land({
      rows: [project()],
      submits: [open(SIGNED), send({ gettingReadyAddress: "" }), open(SIGNED, "b"), send({}, SIGNED, 2, "b", cleared)],
    });
    expect(reloaded.answers[1].joined!.had).toMatchObject({ cleared, repeat: false });
    expect(reloaded.answers[3].joined!.had).toMatchObject({ changes: [], cleared, repeat: true });
    expect(savedOn(reloaded.rows[0])).toEqual(without(WEDDING, "gettingReadyAddress"));

    // His own edit between the two stays.
    const moved = { eventDate: "2028-06-14" };
    const edited = await land({
      rows: [project()],
      submits: [open(SIGNED), send(moved), { form: "edit", set: { event_date: "2028-07-01" } }, send(moved, SIGNED, 2)],
    });
    expect(edited.answers[1].replaced).toEqual(["Date was June 12, 2028 on the project, now June 14, 2028."]);
    expect(edited.answers[3]).toMatchObject({ outcome: "applied", joined: { had: { changes: [], repeat: true } } });
    expect(edited.answers[3].replaced).toBeUndefined();
    expect(edited.answers[3].unapplied).toEqual(["Date stays July 1, 2028 on the project. They sent June 14, 2028."]);
    expect(edited.rows[0].event_date).toBe("2028-07-01");
  });

  test("a detail given after someone else's answers came, with nothing else to change, is told and not written", async () => {
    const { answers: got, rows } = await land({
      rows: [project({ event_date: "2028-06-20" })],
      submits: [
        open(SIGNED, "client"),
        open({ session: SAM }, "partner"),
        send({ weddingParty: "Five each" }, { session: SAM }, 1, "partner"),
        send({ eventDate: "2028-06-12" }, SIGNED, 2, "client"),
      ],
    });
    const line = "Date stays June 20, 2028 on the project. They sent June 12, 2028.";
    expect(got[3]).toMatchObject({ outcome: "applied", unapplied: [line], joined: { had: { changes: [] } } });
    expect(got[3].replaced).toBeUndefined();
    expect(rows[0].event_date).toBe("2028-06-20");
    expect(savedOn(rows[0]).weddingParty).toBe("Five each");
    expect(notesOn(rows[0])).toContain(`Not changed by the questionnaire. ${line}`);
  });

  test("a project that changes while they're saved is read and joined again", async () => {
    const again = { ...WEDDING, venueName: "Oak Barn" };
    const { answers: got, rows, drawn } = await land({
      rows: [project()],
      meanwhile: [{ questionnaire_snapshot: JSON.stringify(again), event_date: "2028-06-20" }],
      submits: [open(LINK), send({ weddingParty: "Five each" }, LINK)],
    });
    expect(got[1]).toMatchObject({ outcome: "applied" });
    expect(savedOn(rows[0])).toEqual({ ...again, weddingParty: "Five each" });
    expect(rows[0].event_date).toBe("2028-06-20");
    // Drawn again, from what they are now, and only that one listed.
    expect(drawn.map((d) => [d.url, d.read.venueName, d.read.eventDate])).toEqual([
      [plan(1).url, "Quiet Hall", "2028-06-12"],
      [plan(1).url.replace(".pdf", "-2.pdf"), "Oak Barn", "2028-06-20"],
    ]);
    expect(plansOn(rows[0])).toEqual([drawn[1].url]);

    // Signed in, the answers that landed first aren't written over.
    const refused = await land({
      rows: [project()],
      meanwhile: [{ questionnaire_snapshot: JSON.stringify(again) }],
      submits: [open(SIGNED), send({ weddingParty: "Five each" })],
    });
    expect(refused.answers[1]).toEqual({ refused: "changed" });
    expect(savedOn(refused.rows[0])).toEqual(again);
    expect(plansOn(refused.rows[0])).toEqual([]);

    // One that keeps changing for a second takes them all the same, and so does
    // a set Julian accepts meanwhile.
    const busy = [{}, {}, {}, {}];
    const late = await land({ rows: [project()], meanwhile: busy, submits: [open(LINK), send({ weddingParty: "Five" }, LINK)] });
    expect(late.answers[1]).toMatchObject({ outcome: "applied" });
    expect(savedOn(late.rows[0]).weddingParty).toBe("Five");
    const accepted = await land({
      rows: [project(holding({ email: AVERY, venueName: "Oak Barn" }))],
      meanwhile: busy,
      submits: [accept(2)],
    });
    expect(accepted.answers[0]).toMatchObject({ ok: true });
    expect(savedOn(accepted.rows[0]).venueName).toBe("Oak Barn");

    // One that won't stand still, and a store that fails, lose nothing there.
    for (const trouble of [{ meanwhile: [...busy, {}] }, { unwritten: 1 }]) {
      const lost = await land({ rows: [project()], ...trouble, submits: [open(LINK), send({ weddingParty: "Five" }, LINK)] });
      expect(lost.answers[1], JSON.stringify(trouble)).toHaveProperty("threw");
      expect(savedOn(lost.rows[0])).toEqual(WEDDING);
      expect(plansOn(lost.rows[0])).toEqual([]);
    }
  });

  test("a form that opened signed in and comes without that sign-in is refused, whatever the project has", async () => {
    const none = { questionnaire_snapshot: null, questionnaire_at: null };
    const PHOTOGRAPHER = { session: "second@example.com" };
    for (const [name, way] of Object.entries<Way>({ "no one": {}, "a second photographer": PHOTOGRAPHER })) {
      for (const [had, rows] of Object.entries({
        answers: [project()],
        none: [project(none)],
        "answers waiting": [project({ ...none, ...holding(WEDDING) })],
      })) {
        // With the link's key, which alone would do, and without it.
        for (const keyed of [LINK, {}] as Way[]) {
          const got = await land({
            rows,
            submits: [
              { form: "open", as: "a", service: "weddings", projectId: idOf(1), ...keyed, ...SIGNED },
              {
                form: "questionnaire",
                input: {
                  name: "Avery Lane",
                  email: AVERY,
                  service: "weddings",
                  answers: { ...without(WEDDING, "gettingReadyAddress"), weddingParty: "Five each" },
                  projectId: idOf(1),
                  trust: { sessionEmail: way.session, ...(keyed.link ? { keyFor: idOf(1) } : {}) },
                  changed: ["gettingReadyAddress", "weddingParty"],
                  opened: { ids: Object.keys(WEDDING), seen: "any" },
                  pdf: plan(1),
                  checked: true,
                },
              },
            ],
          });
          const which = `${name}, ${had}, ${keyed.link ? "keyed" : "no key"}`;
          expect(got.answers[1], which).toEqual({ refused: "signed-out" });
          expect(got.rows, which).toEqual(rows);
          expect(got.drawn, which).toEqual([]);
        }
      }
    }
    // An unfinished one, and one under another address, hear the same.
    for (const more of [{ venueName: "" }, { email: "someone@example.com" }] as Answers[]) {
      const got = await land({ rows: [project()], submits: [open(SIGNED), send(more, PHOTOGRAPHER)] });
      expect(got.answers[1], JSON.stringify(more)).toEqual({ refused: "signed-out" });
      expect(got.rows).toEqual([project()]);
    }
  });

  test("the key alone clears nothing, and a change is taken at its word only on the project the link named", async () => {
    const posted = (trust: Record<string, string>, projectId = idOf(1), rest = {}): Step => ({
      form: "questionnaire",
      input: {
        name: "Avery Lane",
        email: AVERY,
        service: "weddings",
        answers: { email: AVERY, fullName: "Avery Lane", weddingParty: "Five each", inspirationFiles: files("cake.jpg") },
        projectId,
        trust,
        changed: ["gettingReadyAddress", "inspirationFiles"],
        ...rest,
      },
    });
    const { answers: got, rows } = await land({ rows: [project()], submits: [posted({ keyFor: idOf(1) })] });
    expect(got[0]).toMatchObject({ outcome: "applied", trusted: { by: "key" } });
    expect(savedOn(rows[0])).toEqual({ ...WEDDING, inspirationFiles: files("arch.jpg", "table.jpg", "cake.jpg") });

    // Elsewhere every answer posted counts, and only adds.
    const elsewhere = await land({
      rows: [project(), lead(2, { email: "someone@example.com" })],
      submits: [posted({ sessionEmail: AVERY }, idOf(2))],
    });
    expect(elsewhere.answers[0]).toMatchObject({ id: idOf(1), outcome: "applied", trusted: { by: "session" } });
    expect(savedOn(elsewhere.rows[0])).toEqual({
      ...WEDDING,
      weddingParty: "Five each",
      inspirationFiles: files("arch.jpg", "table.jpg", "cake.jpg"),
    });
  });

  test("the link under an address the project doesn't have is told so only when it left out what the project has", async () => {
    const OTHER = "avery.work@example.com";
    const rows = [project()];
    const short = await land({ rows, submits: [open(LINK), send({ email: OTHER, weddingParty: "Five each" }, LINK)] });
    expect(short.answers[1]).toEqual({ refused: "email" });
    expect(short.rows).toEqual(rows);
    expect(short.drawn).toEqual([]);

    // What's wrong with a file or a text comes first.
    const elsewhere = files("arch.jpg").replace("/questionnaires/weddings/", "/questionnaires/newborn/");
    const file = await land({ rows, submits: [open(LINK), send({ email: OTHER, inspirationFiles: elsewhere }, LINK)] });
    expect(file.answers[1]).toMatchObject({ refused: "problem", problem: expect.stringContaining("isn't one of this form's uploads") });

    // Every question answered goes to that address's own project.
    const whole = await land({ rows, submits: [open(LINK), send({ ...WEDDING, email: OTHER }, LINK)] });
    expect(whole.answers[1]).toMatchObject({ created: true });
    expect(whole.answers[1].id).not.toBe(idOf(1));
    expect(whole.rows[0]).toEqual(rows[0]);
    expect(whole.rows[1]).toMatchObject({ email: OTHER });

    // A project with none leaves nothing out, and without the key nothing says
    // the project has any: the question that's missing is named.
    const missing = { refused: "problem", problem: expect.stringMatching(/^Missing required field: /) };
    const none = project({ questionnaire_snapshot: null, questionnaire_at: null });
    const first = await land({ rows: [none], submits: [open(LINK), send({ email: OTHER }, LINK)] });
    expect(first.answers[1]).toMatchObject(missing);
    const bare = await land({ rows, submits: [open({}), send({ email: OTHER }, {})] });
    expect(bare.answers[1]).toMatchObject(missing);
  });

  test("without trust it's checked by itself, in the same words whatever the project has", async () => {
    const short = without(WEDDING, "venueName");
    const bare = (answers: Answers): Step => ({
      form: "questionnaire",
      input: { name: "Avery Lane", email: AVERY, service: "weddings", answers, projectId: idOf(1), pdf: plan(1), checked: true },
    });
    const refused = { refused: "problem", problem: "Missing required field: Ceremony venue name" };
    for (const rows of [[project()], [project({ questionnaire_snapshot: null })], []]) {
      const got = await land({ rows, submits: [bare(short)] });
      expect(got.answers).toEqual([refused]);
      expect(got.rows).toEqual(rows);
      expect(got.drawn).toEqual([]);
    }
    const held = await land({ rows: [project()], submits: [bare({ ...WEDDING, venueName: "Oak Barn" })] });
    expect(held.answers[0]).toMatchObject({ outcome: "held" });
    expect(held.answers[0].joined).toBeUndefined();
    expect(savedOn(held.rows[0])).toEqual(WEDDING);
  });

  test("a project its link can't be read by, found by the address, is the one the link named", async () => {
    // His own date differs from theirs, and they left it alone.
    const row = project({ event_date: "2028-06-20" });
    for (const [name, way] of both) {
      const { answers: got, rows, drawn } = await land({
        rows: [row],
        unread: 1,
        submits: [open(way), send({ weddingParty: "Five each" }, way)],
      });
      expect(got[1], name).toMatchObject({
        id: idOf(1),
        outcome: "applied",
        trusted: { by: "key" },
        joined: { had: { changes: [{ id: "weddingParty", was: "Four each", now: "Five each" }] } },
      });
      expect(got[1].replaced, name).toBeUndefined();
      expect(savedOn(rows[0]), name).toEqual({ ...WEDDING, weddingParty: "Five each" });
      expect(rows[0].event_date, name).toBe("2028-06-20");
      expect(drawn, name).toHaveLength(1);
    }
    // It comes before one that would rank higher.
    const two = await land({
      rows: [row, project({ id: idOf(2), status: "booked", created_at: "2028-01-02T12:00:00Z" })],
      unread: 1,
      submits: [open(LINK), send({ weddingParty: "Five each" }, LINK)],
    });
    expect(two.answers[1]).toMatchObject({ id: idOf(1), outcome: "applied" });
    expect(savedOn(two.rows[1])).toEqual(WEDDING);
  });

  test("the link's answers aren't lost when its project can't be read or found, and have no plan PDF of a part", async () => {
    // The address leads to another of theirs, where they're held.
    const { answers: got, rows, drawn } = await land({
      rows: [project({ email: null, partner_email: null }), project({ id: idOf(2) })],
      unread: 1,
      submits: [open(LINK), send({ email: AVERY, weddingParty: "Five each" }, LINK)],
    });
    expect(got[1]).toMatchObject({ id: idOf(2), outcome: "held" });
    expect(savedOn(rows[1])).toEqual(WEDDING);
    expect(JSON.parse(String(rows[1].questionnaire_pending))).toMatchObject({ weddingParty: "Five each" });
    expect(drawn).toEqual([]);
  });
});

test.describe("a questionnaire beside his own edits", () => {
  test("the package he changed and the date he cleared stay his, before Booked and after", async () => {
    for (const status of ["new-inquiry", "booked"]) {
      for (const [name, way] of both) {
        const { rows } = await land({
          rows: [project({ status, package: "Premium", event_date: null })],
          submits: [open(way), send({ additionalReception: "A late supper", partnerGettingReady: "No", engagementWanted: "Not sure yet" }, way)],
        });
        expect(rows[0], `${status}, ${name}`).toMatchObject({ package: "Premium", event_date: null });
        expect(savedOn(rows[0]), `${status}, ${name}`).toMatchObject({
          additionalReception: "A late supper",
          package: "Essentials",
          eventDate: "2028-06-12",
        });
      }
    }
  });

  test("a package he changes while they have the form open loses none of their answers", async () => {
    for (const [name, way] of both) {
      const { answers: got, rows, drawn } = await land({
        rows: [project()],
        submits: [
          open(way),
          { form: "edit", set: { package: "Mini" } },
          // One the new package still asks, and one it doesn't.
          send({ venueName: "Oak Barn", gettingReadyAddress: "14 Hidden Lane" }, way),
        ],
      });
      expect(got[2], name).toMatchObject({ outcome: "applied" });
      expect(savedOn(rows[0]), name).toEqual({
        ...WEDDING,
        venueName: "Oak Barn",
        gettingReadyAddress: "14 Hidden Lane",
      });
      expect(rows[0].package, name).toBe("Mini");
      expect(drawn[0].read.package, name).toBe("Mini");
    }
  });

  test("a date of theirs that differs stays as they wrote it when they change something else", async () => {
    const row = project({ status: "booked", event_date: "2028-06-20" });
    const { answers: got, rows, drawn } = await land({
      rows: [row],
      submits: [open(SIGNED), send({ weddingParty: "Five each" })],
    });
    expect(opening({ answers: got } as Landed).earlier).toMatchObject({
      answers: { eventDate: "2028-06-20" },
      wrote: { eventDate: "June 12, 2028" },
    });
    expect(savedOn(rows[0]).eventDate).toBe("2028-06-12");
    expect(rows[0]).toMatchObject({ event_date: "2028-06-20", status: "planning" });
    expect(got[1].replaced).toBeUndefined();
    expect(got[1].joined!.had!.changes.map((c) => c.id)).toEqual(["weddingParty"]);
    expect(drawn[0].read.eventDate).toBe("2028-06-20");
  });

  test("a date they change reaches the project, with what it was", async () => {
    const { answers: got, rows } = await land({
      rows: [project({ event_date: "2028-06-20" })],
      submits: [open(SIGNED), send({ eventDate: "2028-06-21" })],
    });
    expect(rows[0].event_date).toBe("2028-06-21");
    expect(got[1].replaced).toEqual(["Date was June 20, 2028 on the project, now June 21, 2028."]);
    expect(notesOn(rows[0])).toContain(
      "Changed by the questionnaire. Date was June 20, 2028 on the project, now June 21, 2028.",
    );
  });

  test("a package they pick again replaces his, and is told though the answer is the same", async () => {
    for (const [name, way] of both) {
      const { answers: got, rows } = await land({
        rows: [project({ package: "Premium" })],
        submits: [open(way), send({ package: "Essentials" }, way)],
      });
      const line = "Package was Premium on the project, now Essentials.";
      expect(rows[0].package, name).toBe("Essentials");
      expect(got[1], name).toMatchObject({
        outcome: "applied",
        replaced: [line],
        joined: { had: { changes: [], details: true, repeat: false } },
      });
      expect(notesOn(rows[0]), name).toContain(`Changed by the questionnaire. ${line}`);
    }
    // A date he cleared and they gave again was nothing before, so no line
    // says what it was, and it's no repeat either.
    const again = await land({
      rows: [project({ event_date: null })],
      submits: [open(LINK), send({ eventDate: "2028-06-12" }, LINK)],
    });
    expect(again.rows[0].event_date).toBe("2028-06-12");
    expect(again.answers[1].joined!.had).toMatchObject({ changes: [], details: true, repeat: false });
    expect(again.answers[1].replaced).toBeUndefined();
  });

  test("the partner's names stay on their own sides", async () => {
    const { rows } = await land({
      rows: [project({ partner_name: null })],
      submits: [
        open({ session: SAM }),
        send({ fullName: "Sam Lane", email: SAM, partnerFullName: "Avery Lane" }, { session: SAM }),
      ],
    });
    expect(rows[0]).toMatchObject({ client_name: "Avery Lane", email: AVERY, partner_name: "Sam Lane" });
  });

  test("a project whose service changed keeps the old answers, and its form asks for its own package", async () => {
    const service = "engagements-couples";
    const row = project({ service_type: service });
    const { answers: got, rows } = await land({
      rows: [row],
      submits: [
        open(LINK, "a", service),
        send({ package: "Premium" }, LINK),
        send(
          {
            package: "Premium",
            relationshipLength: "Six years",
            vibe: "Warm documentary",
            sessionPurpose: "Engagement",
            preferredDateWindow: "October",
            timeOfDay: "Daytime",
          },
          LINK,
        ),
      ],
    });
    expect(opening({ answers: got } as Landed).answered).toContain("bookingStatus");
    expect(got[1].refused).toBe("problem");
    expect(got[2]).toMatchObject({ outcome: "applied" });
    expect(savedOn(rows[0])).toEqual({
      ...WEDDING,
      package: "Premium",
      relationshipLength: "Six years",
      vibe: "Warm documentary",
      sessionPurpose: "Engagement",
      preferredDateWindow: "October",
      timeOfDay: "Daytime",
    });
  });

  test("files from the project's former service go with a signed-in form, and only the ones it had", async () => {
    const service = "engagements-couples";
    const upload = (name: string, folder: string) => ({
      url: `https://none.private.blob.vercel-storage.com/questionnaires/${folder}/${name}`,
      name,
      size: 10,
    });
    const had = JSON.parse(String(WEDDING.inspirationFiles)) as object[];
    const asked: Answers = {
      package: "Premium",
      relationshipLength: "Six years",
      vibe: "Warm documentary",
      sessionPurpose: "Engagement",
      preferredDateWindow: "October",
      timeOfDay: "Daytime",
    };
    const sent = (photos: object[] | undefined, way: Way = SIGNED) =>
      land({
        rows: [project({ service_type: service })],
        submits: [
          open(way, "a", service),
          send({ ...asked, ...(photos ? { inspirationFiles: JSON.stringify(photos) } : {}) }, way),
        ],
      });
    const photosOn = (landed: Landed) => JSON.parse(String(savedOn(landed.rows[0]).inspirationFiles));

    const untouched = await sent(undefined);
    expect(untouched.answers[1]).toMatchObject({ outcome: "applied" });
    expect(photosOn(untouched)).toEqual(had);
    const added = [...had, upload("pier.jpg", service)];
    const more = await sent(added);
    expect(more.answers[1]).toMatchObject({ outcome: "applied" });
    expect(photosOn(more)).toEqual(added);

    // One it didn't have keeps the folder rule, renamed or not, and so does
    // every one from the link, which was shown none.
    const refused = { refused: "problem", problem: expect.stringContaining("isn't one of this form's uploads") };
    for (const [photos, way] of [
      [[...had, upload("other.jpg", "weddings")], SIGNED],
      [[{ ...had[0], name: "renamed.jpg" }], SIGNED],
      [had, LINK],
    ] as const) {
      const got = await sent([...photos], way);
      expect(got.answers[1], JSON.stringify(photos)).toMatchObject(refused);
      expect(photosOn(got)).toEqual(had);
    }
  });

  test("a surprise proposal with the package left blank asks the proposal's questions", async () => {
    const service = "engagements-couples";
    const row = lead(1, {
      package: "Surprise Proposal",
      event_date: "2028-06-12",
      questionnaire_snapshot: JSON.stringify(PROPOSAL),
      questionnaire_at: CAME,
      updated_at: CAME,
    });
    for (const [name, way] of both) {
      const { answers: got, rows, drawn } = await land({
        rows: [row],
        submits: [open(way, "a", service), send({ anythingElse: "She loves lilies" }, way)],
      });
      const { earlier } = opening({ answers: got } as Landed);
      if (earlier?.by === "link") {
        expect(earlier.kept.sections).toEqual(["Surprise proposal logistics"]);
      }
      expect(got[1], name).toMatchObject({ outcome: "applied" });
      expect(savedOn(rows[0]), name).toMatchObject({ ...PROPOSAL, anythingElse: "She loves lilies" });
      expect(drawn[0].read, name).toMatchObject({ package: "Surprise Proposal", proposalLocation: "By the water" });
      expect(rows[0].package, name).toBe("Surprise Proposal");
    }
  });
});

// Its partner may hold the link from before it was one, so the link alone says
// who the couple are and nothing else, and can't end the surprise.
test.describe("a surprise's own link", () => {
  const SERVICE = "engagements-couples";
  const BOOKING = "00000000-0000-4000-8000-0000000000b1";
  const REMOVED = { partner_email: null, status_history: [{ kind: "note", note: `Partner email removed (${SAM}).` }] };
  const DATE = "They wrote June 20, 2028 for the date. The project still says June 12, 2028.";
  const PACKAGE = "They wrote Essentials for the package. The project still says Surprise Proposal.";
  const row = (columns: Record<string, unknown> = {}) =>
    lead(1, {
      phone: "555-0100",
      partner_email: SAM,
      partner_name: "Sam Lane",
      status: "proposal-sent",
      package: "Surprise Proposal",
      event_date: "2028-06-12",
      guest_count: 2,
      questionnaire_snapshot: JSON.stringify(PROPOSAL),
      questionnaire_at: CAME,
      updated_at: CAME,
      ...columns,
    });
  // The same project alone, and as the proposal of a bundle's booking.
  const bundled = { bundle_id: BOOKING, package: BUNDLE.name, project_name: "Surprise proposal" };
  const bookings = [{ id: BOOKING, label: "Our year", package_name: BUNDLE.name }];
  const engagement = lead(2, { bundle_id: BOOKING, included_in: BUNDLE.name, partner_email: SAM });
  const kinds = {
    "on its own": (columns = {}) => ({ rows: [row(columns)], bookings: [] }),
    "on a bundle's session": (columns = {}) => ({ rows: [row({ ...bundled, ...columns }), engagement], bookings }),
  } satisfies Record<string, (columns?: Record<string, unknown>) => Pick<LandForms, "rows" | "bookings">>;

  // What every one of them opens with.
  const SHORT = {
    details: { fullName: "Avery Lane", email: AVERY, phone: "555-0100", partnerFullName: "Sam Lane" },
    createdAt: "2028-01-01T12:00:00Z",
    booking: null,
    key: expect.stringMatching(/^[0-9a-f]{16}$/),
    earlier: { by: "short" },
    answered: [],
  };
  // Every question the form asks someone who picks Essentials.
  const ESSENTIALS: Answers = {
    bookingStatus: "I'm already booked, let's plan",
    package: "Essentials",
    eventDate: "2028-06-20",
    relationshipLength: "Six years",
    vibe: "Playful & goofy",
    sessionPurpose: "Engagement",
    preferredDateWindow: "October",
    timeOfDay: "Daytime",
  };
  // The proposal's own answers, which only the client gave.
  const SECRET = Object.fromEntries(Object.entries(PROPOSAL).filter(([id]) => id.startsWith("proposal")));

  for (const [kind, of] of Object.entries(kinds)) {
    test(`${kind}: opens with the couple alone while it has or had a partner, and when the check can't be read`, async () => {
      const cases: Record<string, LandForms> = {
        "with a partner": { ...of(), submits: [open(LINK, "a", SERVICE)] },
        "with no answers": { ...of({ questionnaire_snapshot: null, questionnaire_at: null }), submits: [open(LINK, "a", SERVICE)] },
        "with one taken off": { ...of(REMOVED), submits: [open(LINK, "a", SERVICE)] },
        "signed in as the partner": { ...of(), submits: [open({ ...LINK, session: SAM }, "a", SERVICE)] },
        "the check unread": { ...of(), failing: 99, submits: [open(LINK, "a", SERVICE)] },
        "the booking unread": { ...of({ bundle_id: BOOKING }), broken: ["bookings"], submits: [open(LINK, "a", SERVICE)] },
      };
      for (const [name, input] of Object.entries(cases)) {
        const { answers: got } = await land(input);
        expect(got, name).toEqual([SHORT]);
      }
      // An ordinary project reads the same while nobody can say it's one.
      const unread = await land({ ...of({ package: "Essentials", project_name: null }), failing: 99, submits: [open(LINK, "a", SERVICE)] });
      expect(unread.answers).toEqual([SHORT]);
    });

    test(`${kind}: opens in full with no partner ever, for its client signed in, and once it has passed`, async () => {
      const full = { eventDate: "2028-06-12", guestCount: "2" };
      const never = await land({ ...of({ partner_email: null }), submits: [open(LINK, "a", SERVICE)] });
      expect(opening(never)).toMatchObject({ details: full, earlier: { by: "link", kept: { sections: ["Surprise proposal logistics"] } } });
      const client = await land({ ...of(), failing: 99, submits: [open({ ...LINK, ...SIGNED }, "a", SERVICE), open(SIGNED, "b", SERVICE)] });
      for (const n of [0, 1]) {
        expect(opening(client, n), String(n)).toMatchObject({ details: full, earlier: { by: "signed-in", answers: SECRET } });
      }
      for (const [name, columns] of Object.entries({ "the day after": { event_date: "2026-06-12" }, shot: { status: "shot" } })) {
        const passed = await land({ ...of(columns), submits: [open(LINK, "a", SERVICE)] });
        expect(opening(passed).earlier, name).toMatchObject({ by: "link", kept: { sections: ["Surprise proposal logistics"] } });
        expect(opening(passed).booking, name).toEqual(kind === "on its own" ? null : { package: "Surprise Proposal" });
      }
    });

    test(`${kind}: another package and date sent from it change neither, lose no answer, and are told`, async () => {
      const cases: Record<string, Partial<LandForms> & { columns?: Record<string, unknown> }> = {
        "with a partner": {},
        "with one taken off": { columns: REMOVED },
        "with no partner ever": { columns: { partner_email: null } },
        "the check unread": { failing: 99 },
        booked: { columns: { status: "booked" } },
      };
      for (const [name, { columns = {}, ...trouble }] of Object.entries(cases)) {
        const { answers: got, rows } = await land({
          ...of(columns),
          ...trouble,
          submits: [open(LINK, "a", SERVICE), send(ESSENTIALS, LINK)],
        });
        // Opened in full, a booking's session never asks for the package.
        const asks = kind === "on its own" || name !== "with no partner ever";
        const kept = asks ? [DATE, PACKAGE] : [DATE];
        expect(got[1], name).toMatchObject({ outcome: "applied", trusted: { by: "key" } });
        expect(got[1].kept, name).toEqual(kept);
        // Whether the route may say it's in a booking.
        expect(got[1].mayTell, name).toBe(name === "with no partner ever" ? undefined : true);
        expect(got[1].dateSet, name).toBeUndefined();
        expect(got[1].replaced, name).toBeUndefined();
        expect(rows[0], name).toMatchObject({
          package: kind === "on its own" ? "Surprise Proposal" : BUNDLE.name,
          event_date: "2028-06-12",
        });
        expect(savedOn(rows[0]), name).toMatchObject({ ...SECRET, vibe: "Playful & goofy" });
        expect(got[1].joined!.had!.changes.map((c) => c.id), name).not.toContain("proposalLocation");
        expect(notesOn(rows[0]), name).toContain(`Not changed by the questionnaire. ${kept.join(" ")}`);
      }
    });

    test(`${kind}: its client signed in still changes them, the link's key posted too`, async () => {
      const { answers: got, rows } = await land({
        ...of(),
        submits: [
          open({ ...LINK, ...SIGNED }, "a", SERVICE),
          send(kind === "on its own" ? ESSENTIALS : { eventDate: "2028-06-20" }, SIGNED),
        ],
      });
      expect(got[1]).toMatchObject({ outcome: "applied", trusted: { by: "key" } });
      expect(got[1].kept).toBeUndefined();
      expect(got[1].mayTell).toBeUndefined();
      // A booking's session takes its package from Julian alone.
      expect(rows[0]).toMatchObject({
        event_date: "2028-06-20",
        package: kind === "on its own" ? "Essentials" : BUNDLE.name,
      });
    });
  }

  test("a project that can't be read opens empty, with nothing of what its session is", async () => {
    for (const [kind, of] of Object.entries(kinds)) {
      const { answers: got } = await land({ ...of(), unopened: 1, submits: [open(LINK, "a", SERVICE)] });
      expect(got, kind).toEqual([{ details: {}, booking: null, key: SHORT.key, answered: [] }]);
    }
  });

  test("a lead that asked about the bundle keeps its name and every answer, and so does a session whose booking can't be read", async () => {
    const asked = { package: BUNDLE.name, questionnaire_snapshot: JSON.stringify({ ...PROPOSAL, package: "Surprise Proposal" }) };
    const cases: Record<string, LandForms> = {
      "the bundle's lead": { rows: [row(asked)], submits: [] },
      "the booking unread": { ...kinds["on a bundle's session"](), broken: ["bookings"], submits: [] },
    };
    for (const [name, input] of Object.entries(cases)) {
      const { answers: got, rows } = await land({ ...input, submits: [open(LINK, "a", SERVICE), send(ESSENTIALS, LINK)] });
      expect(got[0], name).toEqual(SHORT);
      expect(got[1], name).toMatchObject({ outcome: "applied", kept: [DATE] });
      expect(rows[0], name).toMatchObject({ package: BUNDLE.name, event_date: "2028-06-12" });
      expect(savedOn(rows[0]), name).toMatchObject(SECRET);
    }
  });

  test("first answers are saved whole, and only a project with no single day takes the date", async () => {
    const none = { questionnaire_snapshot: null, questionnaire_at: null };
    for (const [was, now, kept] of [
      ["2028-06-12", "2028-06-12", [DATE, PACKAGE]],
      ["Fall 2028", "2028-06-20", [PACKAGE]],
      [null, "2028-06-20", [PACKAGE]],
    ] as const) {
      const { answers: got, rows } = await land({
        rows: [row({ ...none, event_date: was })],
        submits: [open(LINK, "a", SERVICE), send(ESSENTIALS, LINK)],
      });
      expect(got[1].kept, String(was)).toEqual(kept);
      expect(rows[0], String(was)).toMatchObject({ package: "Surprise Proposal", event_date: now });
      expect(savedOn(rows[0]), String(was)).toMatchObject(ESSENTIALS);
    }
  });

  test("what an earlier visit's full form showed is no word of theirs, and what they typed over it is", async () => {
    const draft = { eventDate: "2028-06-05", guestCount: "80" };
    const rows = [row({ guest_count: 120, questionnaire_snapshot: null, questionnaire_at: null })];
    const sent = (edits: Answers) => land({ rows, submits: [open(LINK, "a", SERVICE), { ...send(edits, LINK), draft } as Step] });
    const left = await sent({ ...ESSENTIALS, eventDate: draft.eventDate });
    expect(left.answers[1]).toMatchObject({ outcome: "applied", kept: [PACKAGE] });
    expect(left.rows[0]).toMatchObject({ event_date: "2028-06-12", guest_count: 120 });
    const typed = await sent(ESSENTIALS);
    expect(typed.answers[1].kept).toEqual([DATE, PACKAGE]);
    expect(typed.rows[0]).toMatchObject({ event_date: "2028-06-12", guest_count: 120 });
  });

  // A wedding in the surprise's booking, whose form asks for one.
  test("a guest count another form's thank-you carried there fills the project's blank one, and never replaces one", async () => {
    const answers = without(WEDDING, "guestCount");
    const none = { questionnaire_snapshot: null, questionnaire_at: null };
    const earlier = { questionnaire_snapshot: JSON.stringify({ ...answers, djInfo: "Quiet Sound" }) };
    const sent = async (columns: Record<string, unknown>, typed: Answers = {}) => {
      const { answers: got, rows } = await land({
        rows: [
          project({ bundle_id: BOOKING, ...columns }),
          lead(2, { bundle_id: BOOKING, partner_email: SAM, package: "Surprise Proposal", event_date: "2028-06-10" }),
        ],
        bookings: [{ id: BOOKING, label: "Our year" }],
        submits: [open(LINK), { ...send({ ...answers, ...typed }, LINK), draft: { guestCount: "80" } } as Step],
      });
      expect(got[0]).toMatchObject({ earlier: { by: "short" } });
      expect(got[1]).toMatchObject({ outcome: "applied", mayTell: true });
      return { count: rows[0].guest_count, saved: savedOn(rows[0]).guestCount, replaced: got[1].replaced };
    };
    for (const [name, had] of Object.entries({ "with none": none, "with answers that leave it out": earlier })) {
      expect(await sent({ ...had, guest_count: null }), name).toEqual({ count: 80, saved: "80" });
      for (const count of [120, 0]) {
        expect(await sent({ ...had, guest_count: count }), `${name}, ${count}`).toEqual({ count, saved: "80" });
      }
    }
    // The answers have another already, which one nobody typed doesn't change.
    expect(await sent({ questionnaire_snapshot: JSON.stringify(WEDDING), guest_count: null })).toEqual({ count: null, saved: "90" });
    // Typed there, it's their word, as on any form.
    expect(await sent({ ...none, guest_count: 120 }, { guestCount: "95" })).toEqual({
      count: 95,
      saved: "95",
      replaced: ["Guest count was 120 on the project, now 95."],
    });
  });

  // A refusal names the question it wants, and "Proposal date" on the
  // partner's screen would be the end of the surprise.
  test("a send that leaves the proposal's questions blank is taken, never refused by their names, from a short form with an old draft or a page left open", async () => {
    const answered = savedOn(row({ package: "Premium" }))!;
    const ordinary = Object.fromEntries(Object.entries(answered).filter(([id]) => !(id in SECRET)));
    const blank = { questionnaire_snapshot: null, questionnaire_at: null };
    const earlier = { questionnaire_snapshot: JSON.stringify({ ...ordinary, package: "Premium" }) };
    const booked = { bundle_id: BOOKING };
    const typed = { ...ESSENTIALS, package: "", eventDate: "2028-06-12" };
    for (const [where, columns] of Object.entries({ "on its own": {}, "in a booking": booked })) {
      for (const [had, theirs] of Object.entries({ "with earlier answers": earlier, "with none": blank })) {
        for (const [who, people] of Object.entries({ "a partner": {}, "one taken off": REMOVED })) {
          const name = `${where}, ${had}, ${who}`;
          const at = (extra: Record<string, unknown>) => ({
            rows: [row({ ...columns, ...theirs, ...people, ...extra })],
            ...("bundle_id" in columns ? { bookings: [{ id: BOOKING, label: "Our year" }] } : {}),
          });
          // The box holds the package a full form showed before.
          const draft = await land({
            ...at({ package: "Surprise Proposal" }),
            submits: [open(LINK, "a", SERVICE), { ...send(typed, LINK), draft: { package: "Premium" }, edits: { ...typed, package: "Premium" } } as Step],
          });
          expect(draft.answers[1], `${name}: a draft`).toMatchObject({ outcome: "applied" });
          expect(draft.answers[1].kept, `${name}: a draft`).toContain("They wrote Premium for the package. The project still says Surprise Proposal.");
          expect(draft.rows[0], `${name}: a draft`).toMatchObject({ package: "Surprise Proposal", event_date: "2028-06-12" });

          const stale = await land({
            ...at({ package: "Premium" }),
            submits: [open(LINK, "a", SERVICE), { form: "edit", set: { package: "Surprise Proposal" } }, send({ ...typed, package: "Premium" }, LINK)],
          });
          expect(stale.answers.at(-1), `${name}: a page left open`).toMatchObject({ outcome: "applied" });
          expect(stale.rows[0], `${name}: a page left open`).toMatchObject({ package: "Surprise Proposal" });
        }
      }
    }
    // With no partner ever, nobody else has the link, and the form shows them.
    const never = await land({
      rows: [row({ ...blank, partner_email: null })],
      submits: [open(LINK, "a", SERVICE), send({ ...typed, package: "Surprise Proposal" }, LINK)],
    });
    expect(never.answers[1]).toEqual({ refused: "problem", problem: expect.stringMatching(/^Missing required field: /) });
  });

  // The partner's own wedding form, and one sent from a surprise's own
  // booking, under the client's address.
  test("a thank-you links to a surprise for its client signed in alone, and to anything else for whoever has the link", async () => {
    const wedding = lead(3, { service_type: "weddings", partner_email: SAM, event_date: "2029-05-05" });
    const keyed = (n: number) => ({ project: idOf(n), key: expect.stringMatching(/^[0-9a-f]{16}$/) });
    const alone = { form: "links", email: AVERY, services: [SERVICE, "weddings"] } as const;
    const booked = { form: "links", email: AVERY, on: { bookingId: BOOKING, sessionId: idOf(3), service: "weddings" } } as const;
    const plain = { package: "Essentials", project_name: null, questionnaire_snapshot: null };
    // Its sessions share the couple.
    const inBooking = (columns: Record<string, unknown> = {}) => ({
      rows: [
        row({ bundle_id: BOOKING, questionnaire_snapshot: null, ...columns }),
        { ...wedding, bundle_id: BOOKING, ...("partner_email" in columns ? { partner_email: columns.partner_email } : {}) },
      ],
      bookings: [{ id: BOOKING, label: "Our year" }],
    });
    const outside = (columns: Record<string, unknown> = {}) => ({ rows: [row(columns), wedding] });
    for (const [name, step, of, others] of [
      ["on its own", alone, outside, { weddings: keyed(3) }],
      ["in a booking", booked, inBooking, {}],
    ] as const) {
      const both = { ...others, [SERVICE]: keyed(1) };
      const ways = [step, { ...step, session: SAM }, { ...step, session: AVERY }];
      // With no partner saved the link would open in full.
      for (const columns of [{}, { partner_email: null }]) {
        const { answers: got } = await land({ ...of(columns), submits: ways });
        expect(got, name).toEqual([others, others, both]);
      }
      const { answers: ordinary } = await land({ ...of(plain), submits: ways });
      expect(ordinary, name).toEqual([both, both, both]);
      const { answers: passed } = await land({ ...of({ event_date: "2026-06-12" }), submits: ways });
      expect(passed, name).toEqual([both, both, both]);
      const { answers: unread } = await land({ ...of(plain), failing: 99, submits: ways });
      expect(unread, name).toEqual([{}, {}, both]);
    }
  });

  test("the inquiry form opens with the client's name, email and phone, and no date or guest count", async () => {
    const { answers: got } = await land({ rows: [row()], submits: [{ form: "known", id: idOf(1) }] });
    expect(got).toEqual([{ fullName: "Avery Lane", email: AVERY, phone: "555-0100" }]);
  });

  test("an email says the form is filled in only where its link opens it in full", async () => {
    const asks = async (input: Pick<LandForms, "rows" | "bookings" | "failing">) =>
      (await land({ ...input, submits: [{ form: "asks", id: idOf(1) }] })).answers[0] as unknown as Record<string, string>;
    const waiting = { questionnaire_snapshot: null, questionnaire_at: null };
    const FILLED = "already filled in with what I have";
    for (const [kind, of] of Object.entries(kinds)) {
      for (const [name, columns] of Object.entries({ "with a partner": {}, "with one taken off": REMOVED })) {
        const said = await asks(of({ ...waiting, ...columns }));
        expect(said.lead, `${kind} ${name}`).toBe("Here it is:");
        expect(said.ask, `${kind} ${name}`).toMatch(/^Here it is: /);
        expect(said.nudge, `${kind} ${name}`).toMatch(/one thing that helps me prepare: /);
        // Its own tips still go to the client alone.
        expect(said.wear, `${kind} ${name}`).toContain(SURPRISE_TIP);
      }
      for (const columns of [{ partner_email: null }, { event_date: "2026-06-12" }, { status: "shot" }]) {
        expect((await asks(of({ ...waiting, ...columns }))).lead, `${kind} ${JSON.stringify(columns)}`).toContain(FILLED);
      }
    }
    const ordinary = row({ ...waiting, package: "Essentials" });
    expect((await asks({ rows: [ordinary] })).nudge).toContain(FILLED);
    expect((await asks({ rows: [ordinary], failing: 99 })).nudge).not.toContain(FILLED);
  });
});

// From Booked on, a form never moves the day or the package by itself.
test.describe("a questionnaire on a booked project", () => {
  const BOOKING = "00000000-0000-4000-8000-0000000000b1";
  const DATE = "They wrote June 14, 2028 for the date. The project still says June 12, 2028.";
  const PACKAGE = "They wrote Essentials for the package. The project still says Premium.";
  const CONTRACT = { type: "contract", label: "Contract", url: "https://example.com/contract", uploadedAt: CAME };
  const bare = (answers: Answers, n = 1, more: Record<string, unknown> = {}): Step => ({
    form: "questionnaire",
    input: { name: "Avery Lane", email: AVERY, service: "weddings", answers, pdf: plan(n), ...more },
  });
  // Every answer, with another date, sent under the link's key.
  const moved = { ...WEDDING, eventDate: "2028-06-14" };
  const keyed = { ...through(1), changed: ["eventDate"] };

  for (const [name, way] of both) {
    test(`${name}: keeps its date and package, saves the answers whole, and says so once`, async () => {
      for (const [which, columns] of Object.entries({
        booked: { status: "booked" },
        planning: { status: "planning" },
        "a lead with its contract in": { documents: [CONTRACT] },
      })) {
        const { answers: got, rows, drawn } = await land({
          rows: [project({ package: "Premium", ...columns })],
          submits: [open(way), send({ eventDate: "2028-06-14", package: "Essentials", guestCount: "120" }, way)],
        });
        // The plan PDF, which goes to the couple, says what was agreed.
        expect(drawn.at(-1)?.read, which).toMatchObject({ eventDate: "2028-06-12", package: "Premium", guestCount: "120" });
        expect(got[1], which).toMatchObject({
          outcome: "applied",
          kept: [DATE, PACKAGE],
          // The guest count is still theirs to give.
          replaced: ["Guest count was 90 on the project, now 120."],
        });
        expect(got[1].unapplied, which).toBeUndefined();
        expect(got[1].dateSet, which).toBeUndefined();
        expect(rows[0], which).toMatchObject({ event_date: "2028-06-12", package: "Premium", guest_count: 120 });
        expect(savedOn(rows[0]), which).toMatchObject({ eventDate: "2028-06-14", package: "Essentials", guestCount: "120" });
        const notes = notesOn(rows[0]).filter((n) => n?.includes("They wrote"));
        expect(notes, which).toEqual([`Not changed by the questionnaire. ${DATE} ${PACKAGE}`]);
      }
    });

    test(`${name}: a date that isn't one day, and one it doesn't have, take the day they give`, async () => {
      for (const [was, replaced] of [
        ["Fall 2028", ["Date was Fall 2028 on the project, now June 14, 2028."]],
        [null, undefined],
      ] as const) {
        const { answers: got, rows, drawn } = await land({
          rows: [project({ status: "booked", event_date: was })],
          submits: [open(way), send({ eventDate: "2028-06-14" }, way)],
        });
        expect(drawn.at(-1)?.read.eventDate, String(was)).toBe("2028-06-14");
        expect(got[1], String(was)).toMatchObject({ outcome: "applied", dateSet: "2028-06-14" });
        expect(got[1].replaced, String(was)).toEqual(replaced);
        expect(got[1].kept, String(was)).toBeUndefined();
        expect(rows[0].event_date, String(was)).toBe("2028-06-14");
      }
    });
  }

  test("a package that makes it a surprise is written with the answers that tell of it", async () => {
    const service = "engagements-couples";
    const couple = (packageName: string, columns: Record<string, unknown> = {}) =>
      project({
        service_type: service,
        package: packageName,
        status: "booked",
        questionnaire_snapshot: JSON.stringify({ fullName: "Avery Lane", email: AVERY, eventDate: "2028-06-12", package: packageName }),
        ...columns,
      });
    const said = { fullName: "Avery Lane", email: AVERY, eventDate: "2028-06-14", package: "Surprise Proposal", proposalLocation: "By the water" };
    const sent = (answers: Answers, more: Record<string, unknown> = {}): Step => ({
      form: "questionnaire",
      input: { name: "Avery Lane", email: AVERY, service, answers, pdf: plan(1), ...more },
    });

    const turned = await land({ rows: [couple("Essentials")], submits: [sent(said, { ...through(1), changed: ["eventDate", "package", "proposalLocation"] })] });
    expect(turned.answers[0]).toMatchObject({
      outcome: "applied",
      replaced: ["Package was Essentials on the project, now Surprise Proposal."],
      kept: [DATE],
    });
    expect(turned.rows[0]).toMatchObject({ package: "Surprise Proposal", event_date: "2028-06-12" });

    // One sold as a proposal stays one.
    const stays = await land({
      rows: [couple("Surprise Proposal")],
      submits: [sent({ ...said, eventDate: "2028-06-12", package: "Essentials", proposalLocation: "" }, { ...through(1), changed: ["package"] })],
    });
    expect(stays.answers[0].kept).toEqual(["They wrote Essentials for the package. The project still says Surprise Proposal."]);
    expect(stays.rows[0].package).toBe("Surprise Proposal");

    // Without the link nothing changes the package, so they wait for review.
    const bareSend = await land({ rows: [couple("Essentials", { questionnaire_snapshot: null, questionnaire_at: null })], submits: [sent(said)] });
    expect(bareSend.answers[0]).toMatchObject({ outcome: "held", tellsSurprise: true });
    expect(bareSend.rows[0]).toMatchObject({ package: "Essentials", questionnaire_snapshot: null });
    const alone = await land({
      rows: [couple("Essentials", { questionnaire_snapshot: null, questionnaire_at: null, partner_email: null })],
      submits: [sent(said)],
    });
    expect(alone.answers[0]).toMatchObject({ outcome: "held" });
    expect(alone.answers[0]).not.toHaveProperty("tellsSurprise");
  });

  test("a package it keeps takes no answers with it", async () => {
    // Essentials asks neither about an engagement session nor both partners'
    // getting ready, and Premium does.
    const HAD = { ...WEDDING, package: "Premium", engagementWanted: "Not sure yet", partnerGettingReady: "No" };
    for (const [name, way] of both) {
      const { answers: got, rows, drawn } = await land({
        rows: [project({ package: "Premium", status: "booked", questionnaire_snapshot: JSON.stringify(HAD) })],
        submits: [open(way), send({ package: "Essentials" }, way)],
      });
      expect(got[1], name).toMatchObject({ outcome: "applied", kept: [PACKAGE] });
      expect(savedOn(rows[0]), name).toEqual({ ...HAD, package: "Essentials" });
      expect(drawn.at(-1)?.read, name).toMatchObject({ package: "Premium", engagementWanted: "Not sure yet" });
      // A package its service no longer offers is read as the answer it had.
      const older = await land({
        rows: [project({ package: "Classic", status: "booked", questionnaire_snapshot: JSON.stringify(HAD) })],
        submits: [open(way), send({ package: "Essentials" }, way)],
      });
      expect(savedOn(older.rows[0]), name).toEqual({ ...HAD, package: "Essentials" });
    }
  });

  test("the alert reads first answers by the package they gave, under the project's date", async () => {
    const wanted = { ...moved, package: "Premium", engagementWanted: "Not sure yet" };
    const { answers: got, rows, drawn } = await land({
      rows: [project({ status: "booked", questionnaire_snapshot: null, questionnaire_at: null })],
      submits: [bare(wanted, 1, { ...through(1), changed: ["eventDate", "package", "engagementWanted"] })],
    });
    expect(got[0]).toMatchObject({
      outcome: "applied",
      joined: { read: { eventDate: "2028-06-12", package: "Premium", engagementWanted: "Not sure yet" } },
    });
    expect(savedOn(rows[0])).toMatchObject({ eventDate: "2028-06-14", package: "Premium", engagementWanted: "Not sure yet" });
    expect(drawn.at(-1)?.read).toMatchObject({ eventDate: "2028-06-12", package: "Essentials" });
  });

  test("before Booked, the date they give is the project's", async () => {
    for (const status of ["new-inquiry", "proposal-sent"]) {
      const { answers: got, rows } = await land({ rows: [project({ status })], submits: [bare(moved, 1, keyed)] });
      expect(got[0], status).toMatchObject({ dateSet: "2028-06-14" });
      expect(got[0].kept, status).toBeUndefined();
      expect(rows[0].event_date, status).toBe("2028-06-14");
    }
  });

  test("a range keeps its days on a booked project, and a closed one keeps whatever date it has", async () => {
    for (const [status, was, says] of [
      ["booked", "November 20-21, 2028", "November 20-21, 2028"],
      ["planning", "Nov 20-21, 2028", "Nov 20-21, 2028"],
      ["archived", "2028-06-12", "June 12, 2028"],
      ["lost", "2028-06-12", "June 12, 2028"],
      ["declined", "Fall 2028", "Fall 2028"],
    ] as const) {
      const { answers: got, rows, drawn } = await land({
        rows: [project({ status, event_date: was })],
        submits: [bare(moved, 1, keyed), bare(moved, 2)],
      });
      const kept = [`They wrote June 14, 2028 for the date. The project still says ${says}.`];
      expect(got[0], `${status} ${was}`).toMatchObject({ outcome: "applied", kept });
      expect(got[0].dateSet, `${status} ${was}`).toBeUndefined();
      expect(rows[0].event_date, `${status} ${was}`).toBe(was);
      // The answers are theirs, whole, and the plan PDF says the project's.
      expect(savedOn(rows[0]).eventDate, `${status} ${was}`).toBe("2028-06-14");
      expect(drawn[0].read.eventDate, `${status} ${was}`).toBe(was);
      // The same ones again say so again.
      expect(got[1].kept, `${status} ${was}`).toEqual(kept);
    }
    // One with no date takes theirs, closed or not.
    const none = await land({ rows: [project({ status: "lost", event_date: null })], submits: [bare(moved, 1, keyed)] });
    expect(none.answers[0]).toMatchObject({ dateSet: "2028-06-14" });
    expect(none.rows[0].event_date).toBe("2028-06-14");
  });

  test("the same answers sent again say the date they gave, so a second alert can say who else is on it", async () => {
    const lead = project({ status: "proposal-sent" });
    const twice = await land({ rows: [lead], submits: [bare(moved, 1, keyed), bare(moved, 2, keyed)] });
    expect(twice.answers).toMatchObject([
      { outcome: "applied", dateSet: "2028-06-14" },
      { outcome: "applied", dateSet: "2028-06-14", joined: { had: { repeat: true } } },
    ]);
    // Without the link: a blank project filled, then found filled.
    const blank = { questionnaire_snapshot: null, questionnaire_at: null, event_date: null };
    const filled = await land({ rows: [project({ ...blank, status: "proposal-sent" })], submits: [bare(moved), bare(moved, 2)] });
    expect(filled.answers).toMatchObject([
      { outcome: "filled", dateSet: "2028-06-14" },
      { outcome: "already", dateSet: "2028-06-14" },
    ]);
    // Changing something else later says nothing new of the date, and a date
    // the project keeps from them is never theirs to say.
    const later = await land({
      rows: [lead],
      submits: [bare(moved, 1, keyed), bare({ ...moved, weddingParty: "Five each" }, 2, { ...through(1), changed: ["weddingParty"] })],
    });
    expect(later.answers[1]).not.toHaveProperty("dateSet");
    const booked = await land({ rows: [project({ status: "booked" })], submits: [bare(moved, 1, keyed), bare(moved, 2, keyed)] });
    expect(booked.answers[1]).not.toHaveProperty("dateSet");
  });

  test("a lead in a booking whose contract is in keeps its date, and so does one whose booking can't be read", async () => {
    const rows = [
      project({ bundle_id: BOOKING, status: "proposal-sent" }),
      lead(2, { bundle_id: BOOKING, status: "proposal-sent" }),
    ];
    const signed = { contract_url: "https://example.com/contract", contract_added_at: CAME };
    const cases: [string, Record<string, unknown>, string[], string[] | undefined][] = [
      ["with its contract", signed, [], [DATE]],
      ["without one", {}, [], undefined],
      ["not read", {}, ["bookings"], [DATE]],
    ];
    for (const [name, columns, broken, kept] of cases) {
      const { answers: got, rows: after } = await land({
        rows,
        bookings: [{ id: BOOKING, label: "Avery's booking", ...columns }],
        broken,
        submits: [bare(moved, 1, keyed)],
      });
      expect(got[0], name).toMatchObject({ outcome: "applied" });
      expect(got[0].kept, name).toEqual(kept);
      expect(got[0].dateSet, name).toBe(kept ? undefined : "2028-06-14");
      expect(after[0].event_date, name).toBe(kept ? "2028-06-12" : "2028-06-14");
      expect(savedOn(after[0]).eventDate, name).toBe("2028-06-14");
    }
  });

  test("a booking's session keeps its date, and its package is never named", async () => {
    const { answers: got, rows } = await land({
      rows: [project({ bundle_id: BOOKING, status: "booked", package: "Premium" })],
      bookings: [{ id: BOOKING, label: "Avery's booking" }],
      submits: [bare(moved, 1, keyed), bare({ ...moved, venueName: "Oak Barn" }, 2)],
    });
    expect(got).toMatchObject([
      { outcome: "applied", kept: [DATE] },
      { outcome: "held", kept: [DATE] },
    ]);
    expect(rows[0]).toMatchObject({ event_date: "2028-06-12", package: "Premium" });
  });

  test("a detail it keeps is told once, from a form opened before newer answers and from a repeat", async () => {
    const late = await land({
      rows: [project({ status: "booked" })],
      submits: [
        open(SIGNED, "client"),
        open({ session: SAM }, "partner"),
        send({ weddingParty: "Five each" }, { session: SAM }, 1, "partner"),
        send({ eventDate: "2028-06-14" }, SIGNED, 2, "client"),
      ],
    });
    expect(late.answers[3]).toEqual({ refused: "changed" });

    const again = await land({
      rows: [project({ status: "booked" })],
      submits: [open(SIGNED), send({ eventDate: "2028-06-14" }), send({ eventDate: "2028-06-14" }, SIGNED, 2)],
    });
    for (const n of [1, 2]) {
      expect(again.answers[n], String(n)).toMatchObject({ outcome: "applied", kept: [DATE] });
      expect(again.answers[n].unapplied, String(n)).toBeUndefined();
      expect(again.answers[n].replaced, String(n)).toBeUndefined();
    }
    expect(again.rows[0].event_date).toBe("2028-06-12");

    // Picked again though the answer is the same.
    const picked = await land({
      rows: [project({ status: "booked", package: "Premium" })],
      submits: [open(LINK), send({ package: "Essentials" }, LINK)],
    });
    expect(picked.answers[1]).toMatchObject({ outcome: "applied", kept: [PACKAGE], joined: { had: { changes: [] } } });
    expect(picked.answers[1].replaced).toBeUndefined();
    expect(picked.rows[0].package).toBe("Premium");
  });

  test("one held, waiting, there already or only filling blanks says what the project keeps", async () => {
    const booked = { status: "booked" };
    const held = await land({ rows: [project(booked)], submits: [bare(moved), bare(moved, 2)] });
    expect(held.answers).toMatchObject([
      { outcome: "held", kept: [DATE] },
      { outcome: "held", waiting: true, kept: [DATE] },
    ]);
    expect(held.rows[0].event_date).toBe("2028-06-12");

    const there = await land({
      rows: [project({ ...booked, questionnaire_snapshot: JSON.stringify(moved) })],
      submits: [bare(moved)],
    });
    expect(there.answers[0]).toMatchObject({ outcome: "already", kept: [DATE] });

    const none = { questionnaire_snapshot: null, questionnaire_at: null };
    const filled = await land({ rows: [project({ ...booked, ...none, package: "Premium" })], submits: [bare(moved)] });
    expect(filled.answers[0]).toMatchObject({ outcome: "filled", kept: [DATE, PACKAGE] });
    expect(filled.answers[0].dateSet).toBeUndefined();
    expect(filled.rows[0]).toMatchObject({ event_date: "2028-06-12", package: "Premium" });
    const blank = await land({ rows: [project({ ...booked, ...none, event_date: null })], submits: [bare(moved)] });
    expect(blank.answers[0]).toMatchObject({ outcome: "filled", dateSet: "2028-06-14" });
    expect(blank.answers[0].kept).toBeUndefined();

    // None of it is said before Booked.
    for (const row of [project(), project(none), project({ questionnaire_snapshot: JSON.stringify(moved) })]) {
      const lead = await land({ rows: [row], submits: [bare(moved)] });
      expect(lead.answers[0].kept).toBeUndefined();
    }
  });
});

test.describe("answers held beside a project's own", () => {
  const SET: Answers = { ...WEDDING, weddingParty: "Six each", venueName: "Oak Barn", timelineNotes: "Toasts at eight" };
  const WAITING = "Some answers held on June 3 are still waiting for your review.";

  for (const [name, way] of both) {
    test(`${name}: a set loses the question they answered, and Accept adds the rest`, async () => {
      const { answers: got, rows, drawn } = await land({
        rows: [project(holding(SET))],
        submits: [open(way), send({ weddingParty: "Five each" }, way)],
      });
      expect(got[1]).toMatchObject({ outcome: "applied", stillHeld: { at: HELD_AT } });
      expect(got[1].clearedHeld).toBeUndefined();
      expect(rows[0]).toMatchObject({
        questionnaire_pending_at: HELD_AT,
        questionnaire_pending_service: "weddings",
        questionnaire_pending_pdf: plan(8).url,
      });
      const left = JSON.parse(String(rows[0].questionnaire_pending)) as Answers;
      expect(left.weddingParty).toBeUndefined();
      expect(left).toMatchObject({ venueName: "Oak Barn", timelineNotes: "Toasts at eight" });
      expect(notesOn(rows[0])).toEqual([WAITING]);
      // What's held is nowhere the client's answers go.
      expect(JSON.stringify([got[1].joined, drawn])).not.toContain("Oak Barn");

      const after = await land({ rows, submits: [accept(2)] });
      expect(after.answers).toEqual([{ ok: true, drop: [plan(8).url] }]);
      expect(savedOn(after.rows[0])).toEqual({
        ...WEDDING,
        weddingParty: "Five each",
        venueName: "Oak Barn",
        timelineNotes: "Toasts at eight",
      });
      expect(after.rows[0].questionnaire_pending).toBeNull();
      // The newer of the two days stands, and the plan is of them all.
      expect(after.rows[0].questionnaire_at).toBe(rows[0].questionnaire_at);
      expect(after.drawn).toMatchObject([{ url: plan(2).url, read: { weddingParty: "Five each", venueName: "Oak Barn" } }]);
      expect(plansOn(after.rows[0])).toEqual([plan(1).url, plan(2).url]);
    });
  }

  test("a project with nothing but a set waiting opens as if it had no answers, and never shows them", async () => {
    const none = { ...project(holding(SET)), questionnaire_snapshot: null, questionnaire_at: null };
    for (const [name, way] of both) {
      const landed = await land({
        rows: [none],
        submits: [open(way), send({ weddingParty: "Five each" }, way), send({ ...WEDDING, weddingParty: "Five each" }, way)],
      });
      const opened = opening(landed);
      expect(opened.earlier, name).toBeUndefined();
      expect(opened.answered, name).toEqual([]);
      for (const said of ["Six each", "Oak Barn", "Toasts at eight"]) {
        expect(JSON.stringify([landed.answers, landed.drawn]), `${name}: ${said}`).not.toContain(said);
      }
      // A question only the set answers is still asked for.
      expect(landed.answers[1], name).toMatchObject({ refused: "problem" });
      // Theirs are its first answers, and what they didn't answer still waits.
      expect(landed.answers[2], name).toMatchObject({ outcome: "applied", stillHeld: { at: HELD_AT } });
      expect(savedOn(landed.rows[0]), name).toEqual({ ...WEDDING, weddingParty: "Five each" });
      const left = JSON.parse(String(landed.rows[0].questionnaire_pending)) as Answers;
      expect(left.weddingParty, name).toBeUndefined();
      expect(left.timelineNotes, name).toBe("Toasts at eight");
    }
  });

  test("a set they answered whole goes with its plan PDF, and one for another service stays whole", async () => {
    const whole = await land({
      rows: [project(holding({ email: SAM, weddingParty: "Six each" }))],
      submits: [open(SIGNED), send({ weddingParty: "Five each" })],
    });
    expect(whole.answers[1]).toMatchObject({ clearedHeld: { at: HELD_AT, pdf: plan(8).url } });
    expect(whole.answers[1].stillHeld).toBeUndefined();
    expect(whole.rows[0]).toMatchObject({ questionnaire_pending: null, questionnaire_pending_at: null });

    const films = holding({ email: AVERY, weddingParty: "Six each" }, "wedding-films");
    const other = await land({ rows: [project(films)], submits: [open(SIGNED), send({ weddingParty: "Five each" })] });
    expect(other.answers[1]).toMatchObject({ stillHeld: { at: HELD_AT } });
    expect(other.rows[0]).toMatchObject(films);
  });

  test("a send that's refused or fails leaves a set whole", async () => {
    const refused = await land({
      rows: [project(holding(SET))],
      meanwhile: [{ questionnaire_snapshot: JSON.stringify({ ...WEDDING, djInfo: "Someone new" }) }],
      submits: [open(SIGNED), send({ weddingParty: "Five each" })],
    });
    expect(refused.answers[1]).toEqual({ refused: "changed" });
    expect(refused.rows[0]).toMatchObject(holding(SET));

    const failed = await land({
      rows: [project(holding(SET))],
      unwritten: 1,
      submits: [open(LINK), send({ weddingParty: "Five each" }, LINK)],
    });
    expect(failed.answers[1]).toHaveProperty("threw");
    expect(failed.rows[0]).toMatchObject(holding(SET));
  });

  test("once they're written, nothing that fails after undoes it, and a plan PDF that isn't listed is told", async () => {
    const broken = ["set_status", "add_document", "add_activity"];
    const booked = { ...project(holding(SET)), status: "booked" };
    const sent = await land({ rows: [booked], broken, submits: [open(LINK), send({ weddingParty: "Five each" }, LINK)] });
    expect(sent.answers[1]).toMatchObject({
      outcome: "applied",
      joined: { had: { changes: [{ id: "weddingParty", was: "Four each", now: "Five each" }] } },
      stillHeld: { at: HELD_AT },
      unlistedPdf: plan(1).url,
    });
    expect(savedOn(sent.rows[0])).toEqual({ ...WEDDING, weddingParty: "Five each" });
    expect(plansOn(sent.rows[0])).toEqual([]);

    const accepted = await land({ rows: [booked], broken, submits: [accept(2)] });
    expect(accepted.answers).toEqual([{ ok: true, drop: [plan(8).url, plan(2).url], withoutPlan: true }]);
    expect(savedOn(accepted.rows[0])).toEqual(SET);
    expect(accepted.rows[0].questionnaire_pending).toBeNull();
  });

  test("a first set of answers whose plan PDF can't be listed is saved all the same, and the PDF is told", async () => {
    const first = (more: Record<string, unknown> = {}): Step => ({
      form: "questionnaire",
      input: { name: "Avery Lane", email: AVERY, service: "weddings", answers: WEDDING, pdf: plan(1), ...more },
    });
    const none = { questionnaire_snapshot: null, questionnaire_at: null };
    for (const [name, rows, outcome] of [
      ["a new project", [], "applied"],
      ["one with no answers", [project(none)], "filled"],
    ] as const) {
      const got = await land({ rows: [...rows], broken: ["add_document"], submits: [first()] });
      expect(got.answers[0], name).toMatchObject({ outcome, unlistedPdf: plan(1).url });
      expect(savedOn(got.rows[0]), name).toEqual(WEDDING);
      expect(plansOn(got.rows[0]), name).toEqual([]);
      const listed = await land({ rows: [...rows], submits: [first()] });
      expect(listed.answers[0], name).toMatchObject({ outcome });
      expect(listed.answers[0], name).not.toHaveProperty("unlistedPdf");
      expect(plansOn(listed.rows[0]), name).toEqual([plan(1).url]);
    }
  });

  test("accepting a set that changes nothing draws no second plan PDF, while the one there is as new as the answers", async () => {
    const listed = (uploadedAt: string) => ({
      documents: [{ id: "d1", type: "questionnaire-pdf", ...plan(1), label: "Wedding Day Plan", uploadedAt }],
    });
    const same = holding({ email: AVERY, weddingParty: WEDDING.weddingParty });
    const current = await land({ rows: [project({ ...same, ...listed("2028-01-01T00:00:00Z") })], submits: [accept(2)] });
    expect(current.answers).toEqual([{ ok: true, drop: [plan(8).url] }]);
    expect(current.drawn).toEqual([]);
    expect(plansOn(current.rows[0])).toEqual([plan(1).url]);
    expect(current.rows[0].questionnaire_pending).toBeNull();

    // An older one, none at all, or a set that does change something: drawn.
    const older = project({ ...same, ...listed("2020-01-01T00:00:00Z") });
    const changes = project({ ...holding({ email: AVERY, venueName: "Oak Barn" }), ...listed("2028-01-01T00:00:00Z") });
    for (const row of [older, project(same), changes]) {
      const got = await land({ rows: [row], submits: [accept(2)] });
      expect(got.drawn).toHaveLength(1);
      expect(plansOn(got.rows[0])).toContain(plan(2).url);
    }
  });

  test("a set held while they're saved stays, less what they answered", async () => {
    const newer = "2026-06-05T15:00:00.000Z";
    const { answers: got, rows } = await land({
      rows: [project()],
      meanwhile: [{ ...holding(SET), questionnaire_pending_at: newer }],
      submits: [open(LINK), send({ weddingParty: "Five each" }, LINK)],
    });
    expect(got[1]).toMatchObject({ stillHeld: { at: newer } });
    expect(JSON.parse(String(rows[0].questionnaire_pending))).toMatchObject({ venueName: "Oak Barn" });
  });

  test("Accept adds a set to the project's answers: what isn't in it stays", async () => {
    const set: Answers = { email: AVERY, fullName: "Avery Lane", venueName: "Oak Barn", eventDate: "2028-06-14" };
    const { answers: got, rows, drawn } = await land({
      rows: [project({ ...holding(set), status: "booked", guest_count: 75 })],
      submits: [accept(2)],
    });
    expect(got).toEqual([{ ok: true, drop: [plan(8).url] }]);
    expect(savedOn(rows[0])).toEqual({ ...WEDDING, venueName: "Oak Barn", eventDate: "2028-06-14" });
    // Only what differs reaches the project.
    expect(rows[0]).toMatchObject({
      event_date: "2028-06-14",
      guest_count: 75,
      status: "planning",
      questionnaire_at: HELD_AT,
    });
    expect(drawn).toMatchObject([{ url: plan(2).url, read: { venueName: "Oak Barn", djInfo: "Harbor Sound" } }]);
    expect(plansOn(rows[0])).toEqual([plan(2).url]);
  });

  // The panel's lines are worked out as Accept does it: on the project as it
  // was, what Accept then changed.
  test("the panel lists what Accept changes on the project, and nothing else", async () => {
    const who = { email: AVERY, fullName: "Avery Lane" };
    const booked = { status: "booked" };
    const none = { questionnaire_snapshot: null, questionnaire_at: null };
    const cases: [string, Record<string, unknown>, Answers, string[]][] = [
      ["a date and a package", booked, { ...who, eventDate: "2028-06-14", package: "Premium" }, [
        "Date: from June 12, 2028 to June 14, 2028",
        "Package: from Essentials to Premium",
      ]],
      ["a partner and a guest count", booked, { ...who, partnerFullName: "Sam Reed", guestCount: "120" }, [
        "Partner's name: from Sam Lane to Sam Reed",
        "Guest count: from 90 to 120",
      ]],
      ["blanks", { ...none, event_date: null, guest_count: null }, { ...who, eventDate: "2028-06-14", guestCount: "120" }, [
        "Date: from blank to June 14, 2028",
        "Guest count: from blank to 120",
      ]],
      // Not the project's, but what their own answers say already.
      ["the date their answers have", { ...booked, event_date: "2028-06-20" }, { ...who, eventDate: "2028-06-12" }, []],
      ["nothing of the project's", booked, { ...who, venueName: "Oak Barn" }, []],
    ];
    const TOLD = {
      Date: "event_date",
      "Partner's name": "partner_name",
      "Guest count": "guest_count",
      Package: "package",
    } as const;
    for (const [name, columns, set, lines] of cases) {
      const row = project({ ...columns, ...holding(set) });
      const { answers: got, rows } = await land({ rows: [row], submits: [{ form: "panel", id: idOf(1) }, accept(2)] });
      expect(got[0], name).toEqual(lines);
      expect(got[1], name).toMatchObject({ ok: true });
      const before: Record<string, unknown> = row;
      const changed = Object.entries(TOLD).filter(([, column]) => (rows[0][column] ?? null) !== (before[column] ?? null));
      expect(changed.map(([label]) => label).sort(), name).toEqual(lines.map((l) => l.split(":")[0]).sort());
      // The log says what each replaced, then that they were accepted.
      const notes = notesOn(rows[0]);
      expect(notes.at(-1), name).toBe("Answers held on June 3, 2026 accepted.");
      const was = lines.filter((l) => !l.includes("from blank"));
      expect(notes.filter((n) => n?.startsWith("Changed by the accepted answers.")), name).toHaveLength(was.length ? 1 : 0);
    }
  });

  test("the panel lists what Accept changes on the session picked, never its package", async () => {
    const BOOKING = "00000000-0000-4000-8000-0000000000b1";
    const set = { ...WEDDING, eventDate: "2028-06-14", package: "Mini" };
    const { answers: got, rows } = await land({
      rows: [
        project({ ...holding(set), bundle_id: BOOKING, status: "booked" }),
        { ...project({ bundle_id: BOOKING, status: "booked", event_date: "2028-06-20", guest_count: null }), id: idOf(2) },
      ],
      bookings: [{ id: BOOKING, label: "Avery's booking" }],
      submits: [
        { form: "panel", id: idOf(1) },
        { form: "panel", id: idOf(1), target: idOf(2) },
        accept(2, { target: idOf(2) }),
      ],
    });
    expect(got[0]).toEqual(["Date: from June 12, 2028 to June 14, 2028"]);
    expect(got[1]).toEqual(["Date: from June 20, 2028 to June 14, 2028"]);
    expect(got[2]).toMatchObject({ ok: true });
    expect(rows[0]).toMatchObject({ event_date: "2028-06-12", package: "Essentials" });
    expect(rows[1]).toMatchObject({ event_date: "2028-06-14", package: "Essentials", guest_count: null });
    expect(notesOn(rows[1])).toEqual(
      expect.arrayContaining([
        "Changed by the accepted answers. Date was June 20, 2028 on the project, now June 14, 2028.",
      ]),
    );
    expect(notesOn(rows[1]).at(-1)).toMatch(/^Questionnaire answers accepted from /);
  });

  test("Accept of an answer that hides others removes none, and the plan PDF leaves them out", async () => {
    const set: Answers = { email: AVERY, fullName: "Avery Lane", gettingReady: "No" };
    const { answers: got, rows, drawn } = await land({ rows: [project(holding(set))], submits: [accept(2)] });
    expect(got).toEqual([{ ok: true, drop: [plan(8).url] }]);
    expect(savedOn(rows[0])).toEqual({ ...WEDDING, gettingReady: "No" });
    expect(drawn[0].read).toMatchObject({ gettingReady: "No", venueName: "Quiet Hall" });
    expect(drawn[0].read.gettingReadyAddress).toBeUndefined();
    expect(drawn[0].read.gettingReadyTime).toBeUndefined();
  });

  test("Accept on a project with no answers takes the set and its plan PDF as they are", async () => {
    const { answers: got, rows, drawn } = await land({
      rows: [project({ ...holding(SET), questionnaire_snapshot: null, questionnaire_at: null })],
      submits: [accept(2)],
    });
    expect(got).toEqual([{ ok: true }]);
    expect(rows[0]).toMatchObject({ questionnaire_snapshot: JSON.stringify(SET), questionnaire_at: HELD_AT });
    expect(plansOn(rows[0])).toEqual([plan(8).url]);
    expect(drawn).toEqual([]);
  });

  test("Accept without a new plan PDF lists none, not even the set's own", async () => {
    const { answers: got, rows } = await land({
      rows: [project(holding(SET))],
      submits: [accept(2, { pdf: undefined })],
    });
    expect(got).toEqual([{ ok: true, drop: [plan(8).url], withoutPlan: true }]);
    expect(savedOn(rows[0])).toEqual(SET);
    expect(plansOn(rows[0])).toEqual([]);
  });

  test("Accept that finds newer answers puts back what they left of the set, or all of it when it can't tell", async () => {
    const theirs = { ...WEDDING, venueName: "The orchard" };
    const claimed = (now: Answers, set: Answers, more: Partial<LandForms> = {}, columns = {}) =>
      land({
        rows: [project({ ...holding(set), ...columns })],
        claimed: { questionnaire_snapshot: JSON.stringify(now) },
        submits: [accept(2)],
        ...more,
      });
    const stale = { ok: false, reason: "stale" };
    const who = { fullName: "Avery Lane", email: AVERY };

    const newer = await claimed(theirs, SET);
    expect(newer.answers).toEqual([stale]);
    expect(newer.rows[0]).toMatchObject({
      ...holding(SET),
      questionnaire_pending: expect.any(String),
      questionnaire_snapshot: JSON.stringify(theirs),
    });
    expect(JSON.parse(String(newer.rows[0].questionnaire_pending))).toEqual({
      ...who,
      weddingParty: "Six each",
      timelineNotes: "Toasts at eight",
    });

    // An answer they took away is settled too. A file they added leaves the
    // set's own waiting.
    const photos = files("cake.jpg");
    const added = { ...without(WEDDING, "gettingReadyAddress"), inspirationFiles: files("arch.jpg", "table.jpg", "new.jpg") };
    const taken = await claimed(added, { ...who, gettingReadyAddress: "9 Hidden Lane", inspirationFiles: photos });
    expect(JSON.parse(String(taken.rows[0].questionnaire_pending))).toEqual({ ...who, inspirationFiles: photos });

    // The same for a question the form no longer asks, whose answers a page
    // opened before it went still sends, ticked boxes as well as files. Words
    // they gave it again settle it.
    const gone = { goneFiles: photos, goneBoxes: ["Held"], goneWords: "Held" };
    const late = await claimed(
      { ...WEDDING, goneFiles: files("new.jpg"), goneBoxes: ["New"], goneWords: "Newer" },
      { ...who, ...gone },
    );
    expect(JSON.parse(String(late.rows[0].questionnaire_pending))).toEqual({ ...who, ...without(gone, "goneWords") });

    // Nothing left: nothing goes back, and its plan PDF is the caller's.
    const none = await claimed(theirs, { ...who, venueName: "Oak Barn" });
    expect(none.answers).toEqual([{ ...stale, pdf: plan(8).url }]);
    expect(notesOn(none.rows[0]).join(" ")).toContain("were not accepted: newer answers replaced them.");
    expect(notesOn(newer.rows[0]).join(" ")).toContain("were not accepted: newer answers came in.");
    expect(none.rows[0]).toMatchObject({ questionnaire_pending: null, questionnaire_snapshot: JSON.stringify(theirs) });

    // Their answers can't be read again, or are another form's.
    for (const whole of [
      await claimed(theirs, SET, { unanswered: 1 }),
      await claimed(theirs, SET, {}, { service_type: "wedding-films" }),
    ]) {
      expect(whole.answers).toEqual([stale]);
      expect(whole.rows[0]).toMatchObject({ ...holding(SET), questionnaire_snapshot: JSON.stringify(theirs) });
    }
    expect([...newer.drawn, ...none.drawn]).toEqual([]);
  });

  test("Accept that can't write puts the set back", async () => {
    const failed = await land({ rows: [project(holding(SET))], unwritten: 1, submits: [accept(2)] });
    expect(failed.answers).toEqual([{ ok: false, reason: "failed", restored: true }]);
    expect(failed.rows[0]).toMatchObject({ ...holding(SET), questionnaire_snapshot: JSON.stringify(WEDDING) });
    expect(failed.drawn).toEqual([]);
  });

  test("Accept onto a booking's other session adds to its answers, and leaves its package", async () => {
    const BOOKING = "00000000-0000-4000-8000-0000000000b1";
    const { answers: got, rows, drawn } = await land({
      rows: [
        project({ ...holding({ ...SET, package: "Mini" }), bundle_id: BOOKING, status: "booked" }),
        { ...project({ bundle_id: BOOKING, status: "booked" }), id: idOf(2) },
      ],
      bookings: [{ id: BOOKING, label: "Avery's booking" }],
      submits: [accept(2, { target: idOf(2) })],
    });
    expect(got).toEqual([{ ok: true, drop: [plan(8).url] }]);
    expect(savedOn(rows[0])).toEqual(WEDDING);
    expect(rows[0].questionnaire_pending).toBeNull();
    expect(savedOn(rows[1])).toEqual({ ...SET, package: "Essentials" });
    expect(rows[1].package).toBe("Essentials");
    expect(plansOn(rows[1])).toEqual([plan(2).url]);
    expect(drawn[0].read.package).toBe("Essentials");
  });
});

// The owner's alert names whoever else is on the date a form gave, and goes
// all the same when that can't be told.
test.describe("who else is on the date a form gave", () => {
  const DAY = "2028-06-12";
  const alert = async (input: Omit<LandForms, "submits">, date: string | undefined = DAY, straight = false) =>
    ((await land({ ...input, submits: [{ form: "alert", id: idOf(1), date, straight }] })).answers[0] as { line?: string }).line;
  const other = (n: number, columns: Record<string, unknown>) =>
    lead(n, { email: "someone@example.com", client_name: "Riley Stone", event_date: DAY, status: "booked", ...columns });

  test("is one line, only when someone is, and names nobody where an answer goes straight to the client", async () => {
    // His own project's date is another day: the one given is what's checked.
    const rows = [lead(1, { event_date: "2028-09-01" }), other(2, { project_name: "Riley's wedding" })];
    expect(await alert({ rows })).toBe("This date: Booked: Riley's wedding.");
    expect(await alert({ rows }, DAY, true)).toBe("Someone else is on this date. Open the project to see who.");

    const BOOKING = "00000000-0000-4000-8000-0000000000b1";
    for (const [name, input, date] of [
      ["another day", { rows }, "2028-06-13"],
      ["not one day", { rows }, "Fall 2028"],
      ["no date", { rows }, ""],
      ["their own other project", { rows: [lead(1), other(2, { email: AVERY })] }, DAY],
      ["their partner's", { rows: [lead(1, { partner_email: SAM }), other(2, { email: SAM })] }, DAY],
      ["their booking's session", { rows: [lead(1, { bundle_id: BOOKING }), other(2, { bundle_id: BOOKING })] }, DAY],
      ["a lead's", { rows: [lead(1), other(2, { status: "responded" })] }, DAY],
    ] as const) {
      for (const straight of [false, true]) {
        expect(await alert({ rows: [...input.rows] }, date, straight), name).toBeUndefined();
      }
    }
  });

  test("a check that fails or doesn't answer leaves the line out, and never holds the alert", async () => {
    const rows = [lead(1), other(2, {})];
    for (const trouble of [{ broken: ["client_records"] }, { stuck: ["client_records"] }]) {
      const started = Date.now();
      expect(await alert({ rows, ...trouble }), JSON.stringify(trouble)).toBeUndefined();
      expect(Date.now() - started, JSON.stringify(trouble)).toBeLessThan(12_000);
    }
  });
});

// An email draft reads the client's answers beside the project's own date.
test("a draft is told where a place labeled by a part of the day is, not the part", async () => {
  const at = async (label: string) => {
    const { answers: got } = await land({
      rows: [lead(1, { locations: [{ label, address: "1 Farm Rd, Leesburg" }] })],
      submits: [{ form: "facts", id: idOf(1) }],
    });
    return (got[0] as unknown as string[]).filter((line) => /Farm Rd|Ceremony|Stone Barn/.test(line)).join(" ");
  };
  expect(await at("Ceremony")).toMatch(/1 Farm Rd, Leesburg/);
  expect(await at("Ceremony")).not.toContain("Ceremony");
  expect(await at("Stone Barn")).toContain("Stone Barn");
});

test("a draft is told which date and package are right while their answers give others", async () => {
  const facts = async (columns: Record<string, unknown>, session?: boolean) =>
    (await land({ rows: [project(columns)], submits: [{ form: "facts", id: idOf(1), session }] })).answers[0] as unknown as string[];
  const right = (told: string[]) => told.filter((f) => f.startsWith("The right "));
  for (const status of ["new-inquiry", "booked", "delivered"]) {
    const told = await facts({ status, event_date: "2028-06-20", package: "Premium" });
    expect(told.some((f) => f.startsWith("Event date: June 20, 2028")), status).toBe(true);
    expect(right(told), status).toEqual([
      "The right date is June 20, 2028, not the June 12, 2028 in their questionnaire answers.",
      "The right package is Premium, not the Essentials in their questionnaire answers.",
    ]);
  }
  expect(right(await facts({}))).toEqual([]);
  expect(right(await facts({ event_date: null, package: null }))).toEqual([]);
  expect(right(await facts({ event_date: "2028-06-20", questionnaire_snapshot: null }))).toEqual([]);

  // A booking's session has its package from the owner. Whether it is one goes
  // by the booking that was read, as on the project's page: one it still names
  // may be gone.
  const apart = { bundle_id: idOf(9), package: "Premium" };
  const pkg = ["The right package is Premium, not the Essentials in their questionnaire answers."];
  expect(right(await facts(apart, true))).toEqual([]);
  expect(right(await facts(apart, false))).toEqual(pkg);
  expect(right(await facts(apart))).toEqual([]);
});

// What the owner's alert says changed (src/lib/answer-changes.ts).
test("what changed is told by the question, in words", () => {
  const form = getQuestionnaire("weddings")!;
  const changes: AnswerChange[] = [
    { id: "eventDate", was: "2028-06-12", now: "2028-06-14" },
    { id: "gettingReadyAddress", was: "12 Hidden Lane" },
    { id: "gettingReadyTime", was: "11:00" },
    { id: "bookedVendors", was: ["DJ / band"], now: ["DJ / band", "Florist"] },
    { id: "referral", now: "instagram" },
    { id: "inspirationFiles", was: files("arch.jpg"), now: files("arch.jpg", "cake.jpg") },
    { id: "secondShooter", was: "Yes", now: "No" },
  ];
  const rows = answerChanges(form, changes, ["gettingReadyAddress"]);
  expect(rows.map((r) => [r.was, r.now])).toEqual([
    ["June 12, 2028", "June 14, 2028"],
    ["12 Hidden Lane", "removed"],
    ["11:00 AM", "no longer asked"],
    ["DJ / band", "DJ / band, Florist"],
    ["not answered", "Instagram"],
    ["arch.jpg", "arch.jpg, cake.jpg"],
    ["Yes", "No"],
  ]);
  expect(rows.map((r) => r.label)).toEqual([
    ...changes.slice(0, 6).map(({ id }) => {
      const field = form.sections.flatMap((s) => s.fields).find((f) => f.id === id)!;
      return field.readAs ?? field.label;
    }),
    "Adding the second-shooter add-on for broader coverage of a large group?",
  ]);
});
