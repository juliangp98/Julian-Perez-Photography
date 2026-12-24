import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { bundleById } from "../../src/lib/bundles";
import type { LandForms } from "./support/land-forms";

// Which project the inquiry form and the questionnaire land on where a
// surprise is in question: one an inquiry names, and one whose check can't be
// read, which the test store can't be made to do. And what becomes of a
// questionnaire sent twice, on a project and on a booking. Run without a
// browser or server, over projects made up here (support/land-forms.ts). What
// the site's own routes do with a surprise is in surprise-access.spec.ts, and
// with a repeat in questionnaire-api.spec.ts.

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
};
type Landed = { answers: Answer[]; asked: number[]; rows: Record<string, unknown>[] };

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
    input: { name: "Sam Lane", email, service, answersJson: JSON.stringify({ vibe: "Relaxed" }), ...through(1) },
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
        answersJson: JSON.stringify(said),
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
