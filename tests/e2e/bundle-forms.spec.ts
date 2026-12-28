import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, hasTestStore } from "./support/fixtures";
import { formKeyFor } from "./support/auth-secret";
import { bookingMoney, newBooking } from "./support/bookings";
import { newProject, patchProject, readProject, stampedAddress } from "./support/test-store";
import { completeQuestionnaire, satisfyVisible } from "./support/questionnaire";
import { getQuestionnaire } from "../../src/lib/questionnaires";

// The forms of a bundle's booking. One of its sessions holds the bundle's
// name as its package and the others hold none, so a session's own form, and
// the submit that checks it, go by the package the bundle gives that session
// (realPackage in src/lib/bundles.ts), or the one it was swapped to. Each
// booking here is seeded as starting a bundle leaves it.

const BUNDLE = "Proposal + Engagement";
const SERVICE = "engagements-couples";

const fieldLabel = (id: string) =>
  getQuestionnaire(SERVICE)!
    .sections.flatMap((s) => s.fields)
    .find((f) => f.id === id)!.label;

// A client's proposal and engagement session in one booking for the bundle,
// `project` being the one that was their project and holds the bundle's name.
async function proposalAndEngagement(
  request: APIRequestContext,
  tag: string,
  project: "proposal" | "engagement",
  packageName = BUNDLE,
) {
  const email = stampedAddress(`bundle forms ${tag}`);
  const make = (kind: string) => newProject(request, `Bundle forms ${tag} ${kind}`, { serviceType: SERVICE, email });
  const sessions = { proposal: await make("proposal"), engagement: await make("engagement") };
  const id = await newBooking(request, Object.values(sessions), `E2E Bundle forms ${tag} ${Date.now()}`);
  await bookingMoney(id, { package_name: packageName, total_cents: 70_000 });
  await patchProject(sessions.proposal.id, { project_name: "Surprise proposal" });
  for (const kind of ["proposal", "engagement"] as const) {
    await patchProject(sessions[kind].id, kind === project ? { package: packageName } : { included_in: packageName });
  }
  return sessions;
}

// Opens a session's keyed form and walks it to its end, answering what each
// section needs, and says which sections it showed and whether it asked how
// many outfits.
async function walkForm(page: Page, id: string) {
  await page.goto(`/questionnaire/${SERVICE}?${new URLSearchParams({ project: id, key: formKeyFor(id), phone: "(703) 555-0177" })}`);
  const sections: string[] = [];
  let asksOutfits = false;
  for (let i = 1; i <= 20; i++) {
    await expect(page.getByText(new RegExp(`^Section ${i} of \\d+$`))).toBeVisible();
    sections.push(...(await page.getByRole("heading", { level: 2 }).allInnerTexts()));
    asksOutfits ||= (await page.getByText(fieldLabel("outfitCount")).count()) > 0;
    await satisfyVisible(page);
    const next = page.getByRole("button", { name: /Next →/ });
    if ((await next.count()) === 0) break;
    await next.click();
  }
  return { sections, asksOutfits };
}

test.describe("a bundle's booking's forms against the test store", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  for (const project of ["proposal", "engagement"] as const) {
    test(`the proposal is asked about the surprise and the engagement session isn't asked how many outfits, when the project was the ${project}`, async ({
      adminRequest,
      page,
    }) => {
      test.slow();
      // A name typed by hand counts whatever its case.
      const name = project === "proposal" ? BUNDLE : "proposal + engagement";
      const { proposal, engagement } = await proposalAndEngagement(adminRequest, project, project, name);

      const asked = await walkForm(page, proposal.id);
      expect(asked.sections).toContain("Surprise proposal logistics");
      expect(asked.sections).not.toContain("Session planning");
      expect(asked.asksOutfits).toBe(false);
      // What the page asked is what the submit checks.
      const submitted = page.waitForResponse(
        (r) => new URL(r.url()).pathname === "/api/questionnaire" && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Submit questionnaire" }).click();
      const res = await submitted;
      expect(res.status(), await res.text()).toBe(200);
      const { answers } = res.request().postDataJSON() as { answers: Record<string, unknown> };
      expect(answers).toHaveProperty("proposalSignal");
      expect(answers).not.toHaveProperty("package");
      // The answers leave the package as it was.
      const stored = project === "proposal" ? name : null;
      expect((await readProject(proposal.id, "package")).package).toBe(stored);

      const session = await walkForm(page, engagement.id);
      expect(session.sections).toContain("Session planning");
      expect(session.sections).not.toContain("Surprise proposal logistics");
      expect(session.asksOutfits).toBe(false);
    });
  }

  test("a session swapped for another package gets that package's questions", async ({ adminRequest, page }) => {
    test.slow();
    const { engagement } = await proposalAndEngagement(adminRequest, "swap", "proposal");
    await patchProject(engagement.id, { package: "Premium", included_in: null });
    const session = await walkForm(page, engagement.id);
    expect(session.sections).toEqual(expect.arrayContaining(["Session planning", "Wedding context"]));
    expect(session.asksOutfits).toBe(true);
  });

  test("a submit is checked by what the session is: the same answers pass on the proposal's link and not on the engagement's", async ({
    adminRequest,
    request,
  }) => {
    const { proposal, engagement } = await proposalAndEngagement(adminRequest, "submit", "engagement");
    const who = { fullName: "E2E Bundle", email: proposal.email, package: "Surprise Proposal" };
    const post = (id: string, leaveOut: string[] = []) => {
      const body = completeQuestionnaire(SERVICE, id, who, formKeyFor(id));
      for (const field of ["package", ...leaveOut]) delete body.answers[field];
      return request.post("/api/questionnaire", { data: { ...body, bookingForm: true } });
    };
    const missing = async (res: Awaited<ReturnType<typeof post>>) => {
      expect(res.status()).toBe(400);
      return (await res.json()).error;
    };
    expect(await missing(await post(proposal.id, ["proposalSignal"]))).toBe(`Missing required field: ${fieldLabel("proposalSignal")}`);
    expect(await missing(await post(engagement.id))).toBe(`Missing required field: ${fieldLabel("sessionPurpose")}`);
    // Out of the booking since the form opened, it's still checked as the proposal.
    const { bundle_id } = await readProject(proposal.id, "bundle_id");
    await patchProject(proposal.id, { bundle_id: null });
    expect(await missing(await post(proposal.id, ["proposalSignal"]))).toBe(`Missing required field: ${fieldLabel("proposalSignal")}`);
    await patchProject(proposal.id, { bundle_id });
    const passed = await post(proposal.id);
    expect(passed.status(), await passed.text()).toBe(200);
    expect(await passed.json()).toMatchObject({ ok: true, attachedToProject: true, booking: true });
  });

  test("the same answers sent twice without a session's link are held once, on one of its two sessions, and never texted about", async ({
    adminRequest,
    keyless,
    fakes,
  }) => {
    const { proposal, engagement } = await proposalAndEngagement(adminRequest, "twice", "proposal");
    const form = completeQuestionnaire(SERVICE, undefined, {
      fullName: "E2E Bundle",
      email: proposal.email,
      package: "Surprise Proposal",
    });
    // Both sessions are of the form's service, so the second send has another
    // to go to.
    const onBoth = () =>
      Promise.all(
        [proposal, engagement].map((s) =>
          readProject(s.id, "questionnaire_snapshot, questionnaire_pending, questionnaire_pending_at"),
        ),
      );
    let first: Awaited<ReturnType<typeof onBoth>> | undefined;
    for (const time of ["once", "twice"]) {
      const res = await keyless.post("/api/questionnaire", { data: form });
      expect(res.status(), time).toBe(200);
      expect(await res.json(), time).toEqual({ ok: true, attachedToProject: false, applied: false });
      const now = await onBoth();
      expect(now.filter((row) => row.questionnaire_pending), time).toHaveLength(1);
      expect(now.filter((row) => row.questionnaire_snapshot), time).toEqual([]);
      if (first) expect(now, time).toEqual(first);
      first = now;
    }
    expect(await fakes.calls("twilio")).toEqual([]);
  });
});
