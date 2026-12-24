import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { bundleById } from "../../src/lib/bundles";
import type { LandForms } from "./support/land-forms";

// Which project the inquiry form and the questionnaire land on where a
// surprise is in question: one an inquiry names, and one whose check can't be
// read, which the test store can't be made to do. Run without a browser or
// server, over projects made up here (support/land-forms.ts). What the site's
// own routes do with a surprise is in surprise-access.spec.ts.

type Answer = { id: string; messageStored?: boolean; existed?: boolean; outcome?: string; trusted?: { by: string } };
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
    expect(form.rows).toEqual([{ ...wedding, questionnaire_pending: JSON.stringify({ vibe: "Relaxed" }) }]);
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
