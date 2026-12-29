import type { APIRequestContext, Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, hasTestStore } from "./support/fixtures";
import {
  addMessage,
  freeDay,
  newProject as createProject,
  patchProject,
  readMessages,
  readProject,
  seedPeople,
  seedPlan,
  stampedAddress,
  testStore,
  type NewProjectOptions,
} from "./support/test-store";
import { formKeyFor } from "./support/auth-secret";
import { addSession, bookingMoney, engagementAndWedding, newBooking } from "./support/bookings";
import { stagesFor } from "../../src/lib/client-status";
import { mailHash } from "../../src/lib/email/inbound";
import {
  ownerNextStep,
  sentTemplates,
  stillReserving,
  type NextStepContext,
  type NextStepProject,
} from "../../src/lib/next-step";
import { dayAgo, formatHumanDate, shiftDay, STUDIO_TIME_ZONE, studioDayOf, studioToday } from "../../src/lib/field-format";
import { projectDisplayName } from "../../src/lib/project-name";
import { fileHref } from "../../src/lib/uploads";
import { uniqueFile } from "./support/blob";
import { partOf } from "./support/hub";
import { openInvoice } from "../../src/lib/project-links";
import { expectFitsPhone } from "./support/page-width";
import { signedWebhook } from "./support/webhook-sign";
import { bccOf, ccOf, sentTo, toOf } from "./support/inbound";
import { htmlOf, openComposeBar, threadStatus, SEND_WAIT } from "./support/thread";
import { appendRich, editor, replaceInRich, richLinks, richText, writeRich } from "./support/rich-text";
import { siteSettingsFallback } from "../../src/lib/site-settings-data";
import { SURPRISE_TIP, outfitLine } from "../../src/lib/what-to-wear";

// The admin project page (/admin/projects/[id]): a header with the facts, the
// stage tracker, the one next step, the status and the follow-up, over five
// tabs (Overview, Call, Messages, Files, Details). The stage and
// next-step rules (src/lib/client-status.ts, src/lib/next-step.ts) are checked
// directly; the page against the test store. Compose's Cc (chips that start
// from the project's list, Keep on this project, the questionnaire text that
// follows the chips) and the Details tab's people card are checked through
// the browser, with every partner and Cc address stamped per run. The Email
// body and the plan summary are rich text: each is read as the text the
// server stores (richText) and its links (richLinks), written by typing
// (writeRich), and a filled body is edited in place (appendRich,
// replaceInRich) so its named links stay. The Details tab's add-ons are added
// and removed there, then read where the client sees them. On a booking's session, the
// checklist reads the booking's coverage and the review asked once for the
// booking, and the held panel picks the session Accept puts a set on. Who else
// is on a project's date shows in its header (the rule is in
// date-check.spec.ts), where a follow-up that's settled stays with why
// (follow-up.spec.ts), and the Overview and the held panel say where a
// client's answers and the project differ (questionnaire-merge.spec.ts).

const TODAY = "2026-11-25";
const ctx = (over: Partial<NextStepContext> = {}): NextStepContext => ({
  today: TODAY,
  sent: new Map(),
  questionnaire: true,
  ...over,
});
const next = (p: Partial<NextStepProject>, c = ctx()) =>
  ownerNextStep({ id: "p", email: "client@example.com", clientName: "Avery Example", serviceType: "weddings", ...p }, c);
const compose = (template: string) => `/admin/projects/p?compose=${template}#compose`;
const tab = (name: string) => `/admin/projects/p?tab=${name}`;
// Templates sent, each "<id>" (on November 1) or "<id>@<day>".
const sent = (...ids: string[]) =>
  ctx({ sent: new Map(ids.map((id) => [id.split("@")[0], id.split("@")[1] ?? "2026-11-01"])) });
const own = (type: string, more: Record<string, string> = {}): Record<string, string> => ({
  type,
  uploadedBy: "julian",
  ...more,
});

test("stages: ten in all, passing over a call and a quote the project never had", () => {
  const fresh = stagesFor({ status: "new-inquiry" });
  expect(fresh.stages).toHaveLength(10);
  expect(fresh).toMatchObject({ step: 1, closed: false });
  expect(fresh.stages[0]).toMatchObject({ label: "Inquiry", state: "current" });
  // Still to come, the call and the quote stay on the path.
  expect(stagesFor({ status: "responded" }).stages).toHaveLength(10);

  // Booked straight from the inquiry: no call, no quote.
  const direct = stagesFor({ status: "booked", statusHistory: [{ status: "new-inquiry" }, { status: "booked" }] });
  expect(direct.stages.map((s) => s.label)).toEqual([
    "Inquiry",
    "Reserving your date",
    "Booked",
    "Planning",
    "Shoot",
    "Editing",
    "Delivered",
    "Complete",
  ]);
  expect(direct.step).toBe(2);

  // A held call and a proposal link count, even when the status jumped them.
  const took = stagesFor({
    status: "booked",
    statusHistory: [{ status: "new-inquiry" }, { status: "booked" }],
    calls: { discovery: { heldAt: "2026-11-01T15:00:00Z" } },
    documents: [{ type: "proposal" }],
  });
  expect(took.stages).toHaveLength(10);
  expect(took.step).toBe(4);

  // Shot and editing are both the Editing stage.
  const shot = stagesFor({ status: "shot" });
  expect(shot.stages[shot.step - 1].label).toBe("Editing");

  // A closed project shows where it stopped.
  const lost = stagesFor({
    status: "lost",
    statusHistory: [
      { status: "new-inquiry" },
      { status: "in-conversation" },
      { status: "proposal-sent" },
      { status: "lost" },
    ],
  });
  expect(lost).toMatchObject({ closed: true, step: 3 });
  expect(lost.stages[2]).toMatchObject({ label: "Quote", state: "current" });
});

test("next step: one per stage, from the inquiry to the referral", () => {
  expect(next({ status: "new-inquiry" })).toMatchObject({
    title: "Reply to the inquiry",
    action: { href: compose("inquiry-reply") },
  });
  // Answered without the inquiry reply, or marked handled on Today: past replying to.
  expect(next({ status: "new-inquiry", lastOutAt: "2026-11-24T15:00:00Z" }).title).toBe(
    "Invite them to a discovery call",
  );
  expect(next({ status: "new-inquiry", todayDismissed: { inquiry: "handled" } }).title).toBe(
    "Invite them to a discovery call",
  );

  // Inviting to the call, holding it, then saving what was said.
  expect(next({ status: "responded" }).action?.href).toBe(compose("discovery-invite"));
  expect(next({ status: "responded" }, sent("discovery-invite"))).toMatchObject({
    title: "Hold the discovery call",
    action: { href: tab("call") },
  });
  // The inquiry reply carries the call link, so no second invite.
  expect(next({ status: "responded" }, sent("inquiry-reply")).title).toBe("Hold the discovery call");
  expect(next({ status: "responded", calls: { discovery: { notes: "Loves the vineyard." } } }).title).toBe(
    "Save the call summary",
  );
  // Set to In conversation by hand with notes from a call not yet summarized:
  // the summary first, then the recap.
  expect(next({ status: "in-conversation", documents: [own("proposal")], calls: { discovery: { notes: "Vineyard." } } }).title).toBe(
    "Save the call summary",
  );
  // A call already held (set back to Responded by hand) goes on to the
  // contract and invoice.
  expect(
    next({ status: "responded", calls: { discovery: { notes: "Loves the vineyard.", heldAt: "2026-11-20T15:00:00Z" } } }),
  ).toMatchObject({ title: "Add the contract and invoice", detail: "Or send the recap first, with a package and price." });

  // With no proposal link: the contract and invoice, or a package and price
  // first, by the recap after a held call and by the quote without one.
  expect(next({ status: "in-conversation", calls: { discovery: { heldAt: "2026-11-20T15:00:00Z" } } })).toMatchObject({
    title: "Add the contract and invoice",
    detail: "Or send the recap first, with a package and price.",
    action: { label: "Add a link", href: tab("links") },
  });
  expect(next({ status: "in-conversation" })).toMatchObject({
    title: "Add the contract and invoice",
    detail: "Or send a quote first, with a package and price.",
    action: { label: "Add a link", href: tab("links") },
  });
  // Booked and welcomed, then set back to a lead by hand: the paperwork it
  // has isn't asked for again.
  expect(
    next({ status: "in-conversation", documents: [own("contract"), own("invoice", { paidAt: "2026-11-01" })] }, sent("booking-welcome")),
  ).toMatchObject({ title: "Check the status" });
  // With one, the email that carries it is the step.
  const proposal = [own("proposal")];
  expect(
    next({ status: "in-conversation", documents: proposal, calls: { discovery: { heldAt: "2026-11-20T15:00:00Z" } } }),
  ).toMatchObject({ title: "Send the recap and proposal", action: { href: compose("discovery-recap") } });
  // In conversation with no call held (moved there by hand): the proposal email.
  expect(next({ status: "in-conversation", documents: proposal })).toMatchObject({
    title: "Send the proposal",
    action: { href: compose("proposal") },
  });

  // Waiting on an answer, with what to do meanwhile.
  const proposed = sent("proposal");
  expect(next({ status: "proposal-sent" }, proposed)).toMatchObject({
    title: "Waiting on Avery's answer",
    action: { href: tab("links") },
  });
  // Set to Quote sent by hand, or the email bounced: it hasn't reached them.
  expect(next({ status: "proposal-sent", documents: proposal }).action?.href).toBe(compose("proposal"));
  expect(next({ status: "proposal-sent" })).toMatchObject({
    title: "Add the contract and invoice",
    action: { href: tab("links") },
  });
  expect(next({ status: "proposal-sent", followUpAt: TODAY }, proposed)).toMatchObject({
    title: "Follow up on the quote",
    action: { href: compose("proposal-follow-up") },
  });
  expect(next({ status: "proposal-sent", holdUntil: "2026-11-20" }, proposed)).toMatchObject({
    title: "The date hold ended",
    detail: "It ran until November 20, 2026. Follow up, or let the date go.",
    // Settled from the page through the Today row it shares.
    handled: "hold:2026-11-20",
  });
  expect(
    next({ status: "proposal-sent", documents: [own("contract"), own("invoice", { dueAt: "2026-12-01" })] }).action
      ?.href,
  ).toBe(compose("contract-deposit"));
  // The retainer paid with a balance still open: they're booked.
  expect(
    next({
      status: "proposal-sent",
      documents: [own("contract"), own("invoice", { paidAt: "2026-11-20" }), own("invoice", { dueAt: "2027-05-01" })],
    }).action?.href,
  ).toBe(compose("booking-welcome"));
  // The contract added, the invoice still to come: a yes, so that comes
  // before a due follow-up or a hold that ran out.
  expect(
    next(
      { status: "proposal-sent", documents: [own("contract")], followUpAt: TODAY, holdUntil: "2026-11-20" },
      sent("proposal"),
    ),
  ).toMatchObject({ title: "Add the invoice", action: { href: tab("links") } });
  // A booking made by phone on a new inquiry: the contract comes before the inquiry reply.
  expect(next({ status: "new-inquiry", documents: [own("contract"), own("invoice")] }).action?.href).toBe(
    compose("contract-deposit"),
  );
  expect(next({ status: "new-inquiry", documents: [own("contract")] }).title).toBe("Add the invoice");
  // A booked lead writing back gets a plain reply, not the inquiry reply.
  expect(
    next({ status: "new-inquiry", lastInAt: "2026-11-23T15:00:00Z", documents: [own("contract")] }).action?.href,
  ).toBe("/admin/projects/p?tab=messages#compose");
  // A booking made on the call, or before a proposal: the contract leads at every lead stage.
  const held = { discovery: { heldAt: "2026-11-20T15:00:00Z" } };
  expect(next({ status: "in-conversation", calls: held, documents: [own("contract"), own("invoice")] }).action?.href).toBe(
    compose("contract-deposit"),
  );
  expect(
    next({ status: "responded", calls: held, documents: [own("contract"), own("invoice", { paidAt: "2026-11-21" })] }).action
      ?.href,
  ).toBe(compose("booking-welcome"));
  // A yes after the hold ran out still gets the contract. A follow-up sent on
  // or after the hold's last day, or the Today row marked handled or snoozed,
  // settles it; the proposal's own follow-up date doesn't.
  expect(
    next({
      status: "proposal-sent",
      holdUntil: "2026-11-20",
      documents: [own("contract"), own("invoice", { dueAt: "2026-12-01" })],
    }).action?.href,
  ).toBe(compose("contract-deposit"));
  expect(next({ status: "proposal-sent", holdUntil: "2026-11-20", followUpAt: "2026-11-27" }, proposed).title).toBe(
    "The date hold ended",
  );
  // The page reads the hold's Today row, as Today does: a follow-up sent from
  // Compose after the hold ended marks it (see the store-backed test below);
  // one only known from the thread doesn't settle it on either.
  expect(
    next({ status: "proposal-sent", holdUntil: "2026-11-20" }, sent("proposal", "proposal-follow-up@2026-11-22")).title,
  ).toBe("The date hold ended");
  expect(
    next({ status: "proposal-sent", holdUntil: "2026-11-20", todayDismissed: { "hold:2026-11-20": "handled" } }, proposed)
      .title,
  ).toBe("Waiting on Avery's answer");
  expect(
    next({ status: "proposal-sent", holdUntil: "2026-11-20", todayDismissed: { "hold:2026-11-20": "2026-11-28" } }, proposed)
      .title,
  ).toBe("Waiting on Avery's answer");
  expect(
    next({ status: "proposal-sent", holdUntil: "2026-11-20", todayDismissed: { "hold:2026-11-20": "2026-11-24" } }, proposed)
      .title,
  ).toBe("The date hold ended");

  // Reserving the date: the paperwork, the retainer, then the welcome.
  expect(next({ status: "booked" }).title).toBe("Add the Square contract and invoice");
  const deposit = sent("contract-deposit");
  // Set to Booked by hand, the links added: the email carrying them comes first.
  expect(next({ status: "booked", documents: [own("contract"), own("invoice", { dueAt: "2026-12-01" })] }).action?.href).toBe(
    compose("contract-deposit"),
  );
  expect(
    next({ status: "booked", documents: [own("contract"), own("invoice", { dueAt: "2026-12-01" })] }, deposit),
  ).toMatchObject({
    title: "Waiting on the signed contract and retainer",
    detail: "It's due December 1, 2026. Mark the invoice paid when it comes in.",
  });
  expect(
    next({ status: "booked", documents: [own("contract"), own("invoice", { dueAt: "2026-11-20" })] }, deposit),
  ).toMatchObject({
    title: "The retainer is overdue",
    action: { href: compose("payment-reminder") },
  });
  // With a balance invoice added too, the retainer is the one named: it's due first.
  expect(
    next(
      {
        status: "booked",
        documents: [own("contract"), own("invoice", { dueAt: "2026-11-20" }), own("invoice", { dueAt: "2027-05-01" })],
      },
      deposit,
    ).detail,
  ).toBe("It was due November 20, 2026.");
  expect(
    next({ status: "booked", documents: [own("contract"), own("invoice", { paidAt: "2026-11-21" })] }).action?.href,
  ).toBe(compose("booking-welcome"));
  // The retainer paid, a balance invoice still open: that's for delivery.
  expect(
    next({
      status: "booked",
      documents: [
        own("contract"),
        own("invoice", { dueAt: "2026-11-10", paidAt: "2026-11-09" }),
        own("invoice", { dueAt: "2027-05-01" }),
      ],
    }).action?.href,
  ).toBe(compose("booking-welcome"));

  expect(next({ status: "new-inquiry", documents: [own("proposal")] }).action?.href).toBe(compose("proposal"));
  // Call notes waiting on their summary come first, and a held call's recap
  // carries the proposal.
  expect(
    next({ status: "new-inquiry", documents: [own("proposal")], calls: { discovery: { notes: "Talked through the day." } } }).title,
  ).toBe("Save the call summary");
  expect(
    next({
      status: "new-inquiry",
      documents: [own("proposal")],
      calls: { discovery: { notes: "Talked through the day.", heldAt: "2026-11-20T15:00:00.000Z" } },
    }).action?.href,
  ).toBe(compose("discovery-recap"));
  // A booking confirmed by the welcome and set back to a lead isn't asked for
  // again, by either side.
  const welcomedLead = { status: "proposal-sent", documents: [own("contract"), own("invoice", { paidAt: "2026-11-20" })] };
  expect(next(welcomedLead, sent("booking-welcome", "proposal")).action?.href).not.toBe(compose("booking-welcome"));
  expect(stillReserving(welcomedLead, true, TODAY)).toBe(false);
  // A lead with Julian's proposal link and no call: the proposal email, unless
  // call notes are waiting on their summary.
  expect(next({ status: "responded", documents: [own("proposal")] }, sent("inquiry-reply"))).toMatchObject({
    title: "Send the proposal",
    action: { href: compose("proposal") },
  });
  expect(
    next(
      { status: "responded", documents: [own("proposal")], calls: { discovery: { notes: "Wants golden hour." } } },
      sent("inquiry-reply"),
    ).title,
  ).toBe("Save the call summary");

  // Set to Contract signed by hand: the welcome first. Then planning starts
  // within two months of the shoot.
  expect(next({ status: "contract-signed" }).action?.href).toBe(compose("booking-welcome"));
  const welcomed = sent("booking-welcome");
  expect(next({ status: "contract-signed" }, welcomed).action?.href).toBe(compose("planning-kickoff"));
  expect(next({ status: "contract-signed", eventDate: "2027-01-10" }, welcomed).action?.href).toBe(
    compose("planning-kickoff"),
  );
  // The kickoff says it sends the questionnaire only when the answers aren't
  // in yet, and only for a service that has one.
  expect(next({ status: "contract-signed" }, welcomed)).toMatchObject({
    title: "Start planning",
    detail: "The kickoff email sends the questionnaire.",
  });
  expect(next({ status: "contract-signed", questionnaireSnapshot: "{}" }, welcomed).detail).toBeUndefined();
  // The shoot came and went with no planning email moving it on: the
  // thank-you, as the client's page reads it as past.
  for (const status of ["contract-signed", "planning"]) {
    expect(next({ status, eventDate: "2026-11-20", questionnaireSnapshot: "{}" }, welcomed), status).toMatchObject({
      title: "Send the thank-you",
      detail: "The shoot was November 20, 2026.",
      action: { href: compose("post-shoot-thank-you") },
    });
  }
  // The welcome still comes first.
  expect(next({ status: "contract-signed", eventDate: "2026-11-20" }).action?.href).toBe(compose("booking-welcome"));
  expect(next({ status: "contract-signed" }, { ...welcomed, questionnaire: false }).detail).toBeUndefined();
  expect(next({ status: "contract-signed", eventDate: "2027-06-12" }, welcomed)).toEqual({
    title: "Booked",
    detail: "Planning starts about two months before the shoot, around April 13, 2027. Nothing to send yet.",
  });

  // Moved to Planning by the client's questionnaire before the booking was
  // done: the retainer, then the welcome, come first.
  const paperwork = [own("contract"), own("invoice")];
  expect(next({ status: "planning", questionnaireSnapshot: "{}", documents: paperwork }, sent("contract-deposit")).title).toBe(
    "Waiting on the signed contract and retainer",
  );
  expect(
    next(
      { status: "planning", questionnaireSnapshot: "{}", documents: [own("contract"), own("invoice", { paidAt: "2026-11-20" })] },
      sent("contract-deposit"),
    ).action?.href,
  ).toBe(compose("booking-welcome"));
  expect(
    next({ status: "scheduled", eventDate: "2026-12-20", documents: paperwork }, sent("contract-deposit")).title,
  ).toBe("Waiting on the signed contract and retainer");
  // Already sent on that detour only ever names the email its step sends:
  // none beside waiting on the retainer, the welcome once it's paid.
  expect(next({ status: "planning", questionnaireSnapshot: "{}", documents: paperwork }, sent("contract-deposit")).once).toBeUndefined();
  expect(
    next(
      { status: "planning", questionnaireSnapshot: "{}", documents: [own("contract"), own("invoice", { paidAt: "2026-11-20" })] },
      sent("contract-deposit"),
    ).once,
  ).toBe("booking-welcome");
  // With only one of the two papers on a project never booked, planning goes
  // on as usual; once it held Booked, the missing one is asked for. Contract
  // signed set by hand confirms the booking.
  expect(next({ status: "planning", questionnaireSnapshot: "{}", documents: [own("invoice")] }).title).toBe(
    "Add the timeline",
  );
  expect(
    next({
      status: "planning",
      questionnaireSnapshot: "{}",
      documents: [own("contract")],
      statusHistory: [{ status: "booked" }, { status: "planning" }],
    }).title,
  ).toBe("Add the Square contract and invoice");
  expect(
    next({
      status: "planning",
      questionnaireSnapshot: "{}",
      documents: paperwork,
      statusHistory: [{ status: "booked" }, { status: "contract-signed" }, { status: "planning" }],
    }).title,
  ).toBe("Add the timeline");
  // Planning: the questionnaire, then the timeline.
  expect(next({ status: "planning" })).toMatchObject({
    title: "Waiting on the questionnaire",
    action: { href: compose("questionnaire-reminder") },
  });
  // The timeline link first, then the email that carries it.
  expect(next({ status: "planning", questionnaireSnapshot: "{}" })).toMatchObject({
    title: "Add the timeline",
    action: { href: tab("links") },
  });
  const timeline = [own("timeline")];
  expect(next({ status: "planning", questionnaireSnapshot: "{}", documents: timeline }).action?.href).toBe(
    compose("timeline-details"),
  );
  expect(next({ status: "planning", documents: timeline }, ctx({ questionnaire: false })).action?.href).toBe(
    compose("timeline-details"),
  );
  // A timeline the client uploaded isn't the one the email sends.
  expect(next({ status: "planning", questionnaireSnapshot: "{}", documents: [{ type: "timeline", uploadedBy: "client" }] }).title).toBe(
    "Add the timeline",
  );

  // The week of the shoot, and after it.
  expect(next({ status: "scheduled", eventDate: "2026-11-28" })).toMatchObject({
    title: "Send the week-of email",
    detail: "The shoot is in 3 days.",
  });
  expect(next({ status: "scheduled", eventDate: "2026-11-28" }, sent("week-of"))).toEqual({
    title: "Shoot in 3 days",
    detail: "November 28, 2026. Nothing to send yet.",
  });
  expect(next({ status: "scheduled", eventDate: "2026-12-15" }).title).toBe("Shoot in 20 days");
  expect(next({ status: "scheduled", eventDate: "2026-11-22" }).action?.href).toBe(compose("post-shoot-thank-you"));
  expect(next({ status: "scheduled", eventDate: "Fall 2026" }).title).toBe("Set the shoot date");
  // A booking left undone comes before the date, as the client's page asks
  // them to sign and pay.
  expect(
    next(
      { status: "scheduled", eventDate: "June 6-7, 2027", documents: [own("contract"), own("invoice")] },
      sent("contract-deposit"),
    ).title,
  ).toBe("Waiting on the signed contract and retainer");
  expect(next({ status: "shot" }).action?.href).toBe(compose("post-shoot-thank-you"));

  // Editing: highlights, the sneak peek, then the gallery (whose email comes
  // first when the gallery is already on, the status set back by hand).
  expect(next({ status: "editing", documents: [own("gallery")] }).action?.href).toBe(compose("gallery-delivery"));
  expect(next({ status: "editing" }).title).toBe("Add the highlights or the gallery");
  expect(next({ status: "editing", documents: [own("highlights")] }).action?.href).toBe(compose("sneak-peek"));
  expect(next({ status: "editing", documents: [own("highlights")] }, sent("sneak-peek")).title).toBe("Add the gallery");
  expect(next({ status: "editing", eventDate: "2026-11-01" }, ctx({ turnaroundDays: 30 })).detail).toBe(
    "The gallery is due December 1, 2026. Adding a link emails no one.",
  );

  // Delivered: the gallery email, the final invoice, then a review.
  expect(next({ status: "delivered" }).title).toBe("Add the gallery");
  expect(next({ status: "delivered", documents: [own("gallery")] }).action?.href).toBe(compose("gallery-delivery"));
  expect(
    next({ status: "delivered", documents: [own("gallery"), own("invoice", { dueAt: "2026-12-10" })] }, sent("gallery-delivery"))
      .title,
  ).toBe("Waiting on the final invoice");
  expect(next({ status: "delivered", documents: [own("gallery")] }, sent("gallery-delivery")).action?.href).toBe(
    compose("review-request"),
  );
  // Asked for already, while the status hasn't moved.
  expect(next({ status: "delivered", documents: [own("gallery")] }, sent("gallery-delivery", "review-request"))).toEqual({
    title: "Review asked for",
    detail: "Set the status to Complete once it's in.",
  });
  expect(next({ status: "complete" }).action?.href).toBe(compose("referral-ask"));
  expect(next({ status: "complete" }, sent("referral-ask")).title).toBe("All done");
});

// What a project hands over is worked out from its service and its package
// (src/lib/deliveries.ts): a gallery, a full film, or with Solo Hybrid both.
const PHOTOS = { serviceType: "weddings", package: "Silver" };
const FILM = { serviceType: "wedding-films", package: "Story Film" };
const HYBRID = { serviceType: "wedding-films", package: "Solo Hybrid" };
const SENT = {
  highlights: "sneak-peek",
  "highlight-film": "highlight-film",
  gallery: "gallery-delivery",
  film: "film-delivery",
} as const;
type Handed = keyof typeof SENT;
// The step's title with these links on, added in this order, and the emails
// about these kinds gone.
const titleAt = (
  p: Partial<NextStepProject>,
  status: string,
  on: readonly Handed[],
  gone: readonly Handed[] = [],
) => next({ ...p, status, documents: on.map((type) => own(type)) }, sent(...gone.map((kind) => SENT[kind]))).title;

test("next step: a project that owes a film alone, from the highlight film to the review", () => {
  const at = (on: Handed[], gone: Handed[] = []) => titleAt(FILM, "editing", on, gone);
  expect(at([])).toBe("Add the highlight film, or the full film");
  expect(next({ ...FILM, status: "editing" }).action).toEqual({ label: "Add a link", href: tab("links") });
  expect(at(["highlight-film"])).toBe("Send the highlight film");
  expect(next({ ...FILM, status: "editing", documents: [own("highlight-film")] }).action).toEqual({
    label: "Write the email",
    href: compose("highlight-film"),
  });
  expect(at(["highlight-film"], ["highlight-film"])).toBe("Add the full film");
  // Sent with its link typed in, so none is on the project.
  expect(at([], ["highlight-film"])).toBe("Add the full film");
  // A newer highlight film needs no second email.
  expect(at(["highlight-film", "highlight-film"], ["highlight-film"])).toBe("Add the full film");
  // Skipped, or never sent: once the full film is on, nothing asks for it.
  expect(at(["film"])).toBe("Send the full film");
  expect(at(["highlight-film", "film"])).toBe("Send the full film");
  expect(at(["film", "highlight-film"], ["film"])).toBe("Set the status to Delivered");
  // Photo highlights on a film project.
  expect(at(["highlights"])).toBe("Send the sneak peek");
  expect(at(["highlights"], ["highlights"])).toBe("Add the highlight film, or the full film");

  // Delivered: the film's email, the invoice, then the review, as a gallery.
  const delivered = (docs: Record<string, string>[], ...ids: string[]) =>
    next({ ...FILM, status: "delivered", documents: docs }, sent(...ids));
  expect(delivered([own("film")])).toMatchObject({
    title: "Send the full film",
    action: { label: "Write the email", href: compose("film-delivery") },
    // Noted as sent from the step, as any email that goes once.
    once: "film-delivery",
  });
  expect(delivered([own("highlight-film"), own("film")]).title).toBe("Send the full film");
  expect(delivered([own("film"), own("invoice", { dueAt: "2026-12-10" })], "film-delivery").title).toBe(
    "Waiting on the final invoice",
  );
  expect(delivered([own("film")], "film-delivery").action?.href).toBe(compose("review-request"));
  // Another full film added since asks for no second email.
  expect(delivered([own("film"), own("film")], "film-delivery").action?.href).toBe(compose("review-request"));
  // A client's own upload never stands in for Julian's.
  expect(delivered([own("film", { uploadedBy: "client" })]).title).toBe("Add the full film");
});

test("next step: a Solo Hybrid waits for the gallery and the full film, each email in the order the links were added", () => {
  const at = (on: Handed[], gone: Handed[] = []) => titleAt(HYBRID, "editing", on, gone);
  expect(at([])).toBe("Add the highlights, the gallery or a film");
  expect(at(["highlights"])).toBe("Send the sneak peek");
  expect(at(["highlights"], ["highlights"])).toBe("Add the gallery or a film");
  expect(at(["highlight-film"])).toBe("Send the highlight film");
  expect(at(["highlight-film"], ["highlight-film"])).toBe("Add the highlights, the gallery or the full film");
  // Both first looks: the one added first, then the other.
  expect(at(["highlights", "highlight-film"])).toBe("Send the sneak peek");
  expect(at(["highlight-film", "highlights"])).toBe("Send the highlight film");
  expect(at(["highlights", "highlight-film"], ["highlights"])).toBe("Send the highlight film");
  expect(at(["highlight-film", "highlights"], ["highlight-film"])).toBe("Send the sneak peek");
  expect(at(["highlights", "highlight-film"], ["highlights", "highlight-film"])).toBe("Add the gallery or the full film");
  // The gallery first.
  expect(at(["gallery"])).toBe("Send the gallery");
  expect(at(["gallery"], ["gallery"])).toBe("Add the highlight film, or the full film");
  expect(at(["gallery", "highlight-film"], ["gallery"])).toBe("Send the highlight film");
  expect(at(["gallery", "highlight-film"], ["gallery", "highlight-film"])).toBe("Add the full film");
  // The full film first.
  expect(at(["film"])).toBe("Send the full film");
  expect(at(["film"], ["film"])).toBe("Add the highlights or the gallery");
  expect(at(["film", "highlights"], ["film", "highlights"])).toBe("Add the gallery");
  // One emailed with its address typed in, and no link of it on the project.
  expect(at([], ["gallery"])).toBe("Add the highlight film, or the full film");
  expect(at([], ["film"])).toBe("Add the highlights or the gallery");
  expect(at(["film"], ["gallery"])).toBe("Send the full film");

  // Both on moves it to Delivered: each email in the order added, then the review.
  const delivered = (on: Handed[], gone: Handed[] = []) => titleAt(HYBRID, "delivered", on, gone);
  expect(delivered(["gallery", "film"])).toBe("Send the gallery");
  expect(delivered(["film", "gallery"])).toBe("Send the full film");
  expect(delivered(["gallery", "film"], ["gallery"])).toBe("Send the full film");
  expect(delivered(["film", "gallery"], ["film"])).toBe("Send the gallery");
  expect(
    next(
      { ...HYBRID, status: "delivered", documents: [own("gallery"), own("film")] },
      sent("gallery-delivery", "film-delivery"),
    ).action?.href,
  ).toBe(compose("review-request"));
});

test("next step: a photo project with a film added keeps its photo steps, and the film's email comes in its turn", () => {
  const at = (on: Handed[], gone: Handed[] = []) => titleAt(PHOTOS, "editing", on, gone);
  expect(at([])).toBe("Add the highlights or the gallery");
  for (const look of ["highlight-film", "film"] as const) {
    expect(at([look]), look).toBe(look === "film" ? "Send the full film" : "Send the highlight film");
    expect(at([look], [look]), look).toBe("Add the highlights or the gallery");
    expect(at([look, "highlights"], [look]), look).toBe("Send the sneak peek");
    expect(at([look, "highlights"], [look, "highlights"]), look).toBe("Add the gallery");
  }
  // Delivered: the gallery and a full film not sent, in the order added.
  const delivered = (on: Handed[], gone: Handed[] = []) => titleAt(PHOTOS, "delivered", on, gone);
  expect(delivered(["gallery", "film"])).toBe("Send the gallery");
  expect(delivered(["film", "gallery"])).toBe("Send the full film");
  expect(delivered(["film", "gallery"], ["film"])).toBe("Send the gallery");
  // A highlight film not sent by then has no step of its own, as highlights.
  expect(delivered(["highlight-film", "gallery"], ["gallery"])).toBe("Ask for a review");
  expect(delivered(["gallery", "highlight-film"], ["gallery"])).toBe("Ask for a review");
  // A full film added late comes before the invoice, the review and the referral.
  const late = [own("gallery"), own("invoice", { dueAt: "2026-12-10" }), own("film")];
  expect(next({ ...PHOTOS, status: "delivered", documents: late }, sent("gallery-delivery")).title).toBe("Send the full film");
  expect(next({ ...PHOTOS, status: "delivered", documents: late }, sent("gallery-delivery", "film-delivery")).title).toBe(
    "Waiting on the final invoice",
  );
  expect(titleAt(PHOTOS, "complete", ["gallery", "film"], ["gallery"])).toBe("Send the full film");
  expect(titleAt(PHOTOS, "complete", ["gallery", "film"], ["gallery", "film"])).toBe("Ask for a referral");
});

test("next step: a status set by hand wins, set forward or back, and a changed package is worked out again", () => {
  // Delivered with one of the two on: the other is never asked for.
  expect(titleAt(HYBRID, "delivered", ["gallery"], ["gallery"])).toBe("Ask for a review");
  expect(titleAt(HYBRID, "delivered", ["film"], ["film"])).toBe("Ask for a review");
  expect(titleAt(HYBRID, "delivered", ["film"])).toBe("Send the full film");
  expect(titleAt(FILM, "delivered", ["gallery"])).toBe("Send the gallery");
  // With neither on, what it owes, a first look left out.
  expect(titleAt(PHOTOS, "delivered", [])).toBe("Add the gallery");
  expect(titleAt(FILM, "delivered", ["highlight-film"])).toBe("Add the full film");
  expect(titleAt(HYBRID, "delivered", ["highlights"])).toBe("Add the gallery or the full film");
  // At Complete nothing missing is asked for: it may have gone outside the site.
  for (const p of [PHOTOS, FILM, HYBRID]) {
    expect(titleAt(p, "complete", []), p.package).toBe("Ask for a referral");
    expect(titleAt(p, "complete", ["highlight-film"]), p.package).toBe("Ask for a referral");
  }

  // Back at Editing with everything out and sent, only the status is left. A
  // highlight film added then is sent first.
  expect(next({ ...PHOTOS, status: "editing", documents: [own("gallery")] }, sent("gallery-delivery"))).toEqual({
    title: "Set the status to Delivered",
  });
  expect(titleAt(PHOTOS, "editing", ["highlights", "gallery"], ["gallery"])).toBe("Set the status to Delivered");
  expect(titleAt(PHOTOS, "editing", ["gallery", "highlight-film"], ["gallery"])).toBe("Send the highlight film");
  expect(titleAt(PHOTOS, "editing", ["gallery", "highlight-film"], ["gallery", "highlight-film"])).toBe(
    "Set the status to Delivered",
  );
  // The package changed after the gallery went: Solo Hybrid still owes the
  // film, and changed back, nothing.
  expect(titleAt(HYBRID, "editing", ["gallery"], ["gallery"])).toBe("Add the highlight film, or the full film");
  expect(titleAt({ ...HYBRID, serviceType: "weddings", package: "Silver" }, "editing", ["gallery"], ["gallery"])).toBe(
    "Set the status to Delivered",
  );
});

test("next step: the due line names what's missing", () => {
  const detail = (p: Partial<NextStepProject>, on: Handed[], gone: Handed[] = []) =>
    next(
      { ...p, status: "editing", eventDate: "2026-10-02", documents: on.map((type) => own(type)) },
      { ...sent(...gone.map((kind) => SENT[kind])), turnaroundDays: 60 },
    ).detail;
  const adding = "Adding a link emails no one.";
  expect(detail(PHOTOS, [])).toBe(`The gallery is due December 1, 2026. ${adding}`);
  expect(detail(FILM, [])).toBe(`The full film is due December 1, 2026. ${adding}`);
  expect(detail(HYBRID, [])).toBe(`The gallery and full film are due December 1, 2026. ${adding}`);
  expect(detail(HYBRID, ["gallery"], ["gallery"])).toBe(`The full film is due December 1, 2026. ${adding}`);
  expect(detail(HYBRID, [], ["film"])).toBe(`The gallery is due December 1, 2026. ${adding}`);
  // On a first look's email too, and gone with nothing left to come.
  expect(detail(FILM, ["highlight-film"])).toBe("The full film is due December 1, 2026.");
  expect(detail(HYBRID, ["highlights"])).toBe("The gallery and full film are due December 1, 2026.");
  expect(detail(PHOTOS, ["gallery", "highlight-film"], ["gallery"])).toBeUndefined();
});

test("next step: a closed project, a missing email, then an unanswered client come first", () => {
  const wrote = { lastInAt: "2026-11-23T15:00:00Z", lastOutAt: "2026-11-20T15:00:00Z" };
  expect(next({ status: "proposal-sent", ...wrote })).toEqual({
    title: "Answer Avery",
    detail: "Avery wrote 2 days ago.",
    action: { label: "Write a reply", href: "/admin/projects/p?tab=messages#compose" },
    handled: `reply:${wrote.lastInAt}`,
  });
  // A new inquiry's first answer is the inquiry reply; once anything has
  // gone to them, Compose opens on no template.
  expect(next({ status: "new-inquiry", lastInAt: wrote.lastInAt }).action).toEqual({
    label: "Draft a reply",
    href: compose("inquiry-reply"),
  });
  expect(next({ status: "new-inquiry", ...wrote }).action?.href).toBe("/admin/projects/p?tab=messages#compose");
  // A message marked handled, or snoozed past today, on the Today list needs no answer here.
  const key = `reply:${wrote.lastInAt}`;
  const proposed = sent("proposal");
  expect(next({ status: "proposal-sent", ...wrote, todayDismissed: { [key]: "handled" } }, proposed).title).toBe(
    "Waiting on Avery's answer",
  );
  expect(next({ status: "proposal-sent", ...wrote, todayDismissed: { [key]: "2026-11-28" } }, proposed).title).toBe(
    "Waiting on Avery's answer",
  );
  expect(next({ status: "proposal-sent", ...wrote, todayDismissed: { [key]: "2026-11-24" } }, proposed).title).toBe(
    "Answer Avery",
  );
  // Answered outside the site (its inquiry marked handled on Today), a later
  // message gets a plain reply, not the inquiry reply.
  expect(next({ status: "new-inquiry", lastInAt: wrote.lastInAt, todayDismissed: { inquiry: "handled" } }).action?.href).toBe(
    "/admin/projects/p?tab=messages#compose",
  );
  // A new inquiry whose message was marked handled is past replying to; one
  // only snoozed on Today still wants the reply.
  expect(
    next({ status: "new-inquiry", lastInAt: wrote.lastInAt, todayDismissed: { [key]: "handled" } }).title,
  ).toBe("Invite them to a discovery call");
  expect(next({ status: "new-inquiry", todayDismissed: { inquiry: "2026-11-28" } }).title).toBe("Reply to the inquiry");
  // A lost lead writing back is answered; another closed project stays closed.
  expect(next({ status: "lost", ...wrote }).title).toBe("Answer Avery");
  // A message from before it was closed had its answer in the closing.
  expect(
    next({ status: "lost", ...wrote, statusHistory: [{ status: "lost", changedAt: "2026-11-24T15:00:00Z" }] }).title,
  ).toBe("Closed as lost");
  expect(
    next({ status: "lost", ...wrote, statusHistory: [{ status: "lost", changedAt: "2026-11-22T15:00:00Z" }] }).title,
  ).toBe("Answer Avery");
  // A note added after the close isn't the close, nor an older note under the
  // same status (no kind).
  expect(
    next({
      status: "lost",
      ...wrote,
      statusHistory: [
        { status: "lost", changedAt: "2026-11-22T15:00:00Z" },
        { status: "lost", changedAt: "2026-11-24T15:00:00Z" },
      ],
    }).title,
  ).toBe("Answer Avery");
  expect(
    next({
      status: "lost",
      ...wrote,
      statusHistory: [
        { status: "lost", changedAt: "2026-11-22T15:00:00Z" },
        { kind: "note", status: "lost", changedAt: "2026-11-24T15:00:00Z" },
      ],
    }).title,
  ).toBe("Answer Avery");
  expect(next({ status: "archived", ...wrote }).title).toBe("Closed");
  expect(next({ status: "booked", email: "", ...wrote }).title).toBe("Add the client's email");
  expect(
    next({ status: "proposal-sent", lastInAt: "2026-11-20T15:00:00Z", lastOutAt: "2026-11-23T15:00:00Z" }, proposed).title,
  ).toBe("Waiting on Avery's answer");
  expect(next({ status: "booked", email: "" })).toMatchObject({
    title: "Add the client's email",
    action: { href: tab("details") },
  });
  expect(next({ status: "lost" }).action?.href).toBe(compose("re-engagement"));
  expect(next({ status: "lost" }, sent("re-engagement"))).toEqual({
    title: "Closed as lost",
    detail: "A check-in went out. If they write back, it shows here.",
  });
  expect(next({ status: "archived" })).toEqual({
    title: "Closed",
    detail: "Nothing left to do. Change the status to reopen it.",
  });
  // A contract the client uploaded isn't the Square one.
  expect(next({ status: "booked", documents: [{ type: "contract", uploadedBy: "client" }, own("invoice")] }).title).toBe(
    "Add the Square contract and invoice",
  );
});

test("next step: a held email from the client comes before answering, until it's checked, answered or overtaken", () => {
  const held = "2026-11-24T15:00:00Z";
  const waiting = { lastHeldAt: held, lastInAt: "2026-11-20T15:00:00Z", lastOutAt: "2026-11-22T15:00:00Z" };
  const proposed = sent("proposal");
  expect(next({ status: "proposal-sent", ...waiting }, proposed)).toEqual({
    title: "Check Avery's held reply",
    detail: "It came from Avery's address yesterday, but it couldn't be verified. Check on the thread that it's theirs.",
    action: { label: "Open the thread", href: tab("messages") },
    handled: `held:${held}`,
  });
  // Before the client's own unanswered message, too.
  expect(next({ status: "proposal-sent", ...waiting, lastOutAt: "2026-11-19T15:00:00Z" }, proposed).title).toBe(
    "Check Avery's held reply",
  );
  // Marked handled: back to the stage. Snoozed past today: the same.
  expect(next({ status: "proposal-sent", ...waiting, todayDismissed: { [`held:${held}`]: "handled" } }, proposed).title).toBe(
    "Waiting on Avery's answer",
  );
  expect(
    next({ status: "proposal-sent", ...waiting, todayDismissed: { [`held:${held}`]: "2026-11-28" } }, proposed).title,
  ).toBe("Waiting on Avery's answer");
  // Julian wrote since, or the client did: the held one isn't the newest.
  expect(next({ status: "proposal-sent", ...waiting, lastOutAt: "2026-11-25T09:00:00Z" }, proposed).title).toBe(
    "Waiting on Avery's answer",
  );
  expect(next({ status: "proposal-sent", ...waiting, lastInAt: "2026-11-25T09:00:00Z" }, proposed).title).toBe("Answer Avery");
  // A lost lead's held email after the close is checked; one from before isn't.
  const closed = (changedAt: string) => ({ status: "lost", statusHistory: [{ status: "lost", changedAt }] });
  expect(next({ ...closed("2026-11-23T15:00:00Z"), ...waiting }).title).toBe("Check Avery's held reply");
  expect(next({ ...closed("2026-11-24T18:00:00Z"), ...waiting }).title).toBe("Closed as lost");
});

test("next step: a contract at any lead status goes to the invoice, then to sending the two", () => {
  for (const status of ["new-inquiry", "responded", "in-conversation", "proposal-sent"]) {
    expect(next({ status, documents: [own("contract")] }), status).toMatchObject({
      title: "Add the invoice",
      action: { href: tab("links") },
    });
    expect(next({ status, documents: [own("contract"), own("invoice")] }), status).toMatchObject({
      title: "Send the contract and retainer",
      action: { href: compose("contract-deposit") },
    });
  }
});

test("next step: a booking's session at a lead status reads as a project of its own does, but with nothing added yet its paperwork goes on the booking", () => {
  const booking = {
    label: "Avery's bookings",
    welcomedOn: false,
    anyWelcome: false,
    covered: false,
    // The contract and invoice are on one of the sessions.
    nothingAdded: false,
    review: { session: false },
  } as NonNullable<NextStepContext["booking"]>;
  const calls = { discovery: { heldAt: "2026-11-20T15:00:00Z" } };
  for (const p of [
    { status: "responded", calls },
    { status: "in-conversation" },
    { status: "in-conversation", calls },
    { status: "proposal-sent" },
    { status: "in-conversation", documents: [own("proposal")] },
  ]) {
    expect(next(p, ctx({ booking })), p.status).toEqual(next(p));
  }
  // With no contract or invoice on it or any session, the default step opens
  // the booking; a proposal link still sends its email.
  const empty = ctx({ booking: { ...booking, nothingAdded: true } });
  const opensBooking = { label: "Open the booking", href: "/admin/projects/p?tab=details#booking-money" };
  for (const [p, send] of [
    [{ status: "responded", calls }, "Or send the recap first, with a package and price."],
    [{ status: "in-conversation" }, "Or send a quote first, with a package and price."],
    [{ status: "in-conversation", calls }, "Or send the recap first, with a package and price."],
    [{ status: "proposal-sent" }, "Or send a quote first, with a package and price."],
  ] as const) {
    expect(next(p, empty), p.status).toEqual({
      title: "Add the contract and retainer",
      detail: `They cover all of Avery's bookings. ${send}`,
      action: opensBooking,
    });
  }
  const proposal = { status: "in-conversation", documents: [own("proposal")] };
  expect(next(proposal, empty)).toEqual(next(proposal));
});

test("sent templates: an email or a log line in a renamed template's earlier words still counts", () => {
  const out = (subject: string) => sentTemplates([{ direction: "out", subject, wentOut: true }], []);
  expect(out("Your proposal for Avery's Wedding").has("proposal")).toBe(true);
  expect(out("Following up on your proposal").has("proposal-follow-up")).toBe(true);
  expect(out("Your quote for Avery's Wedding").has("proposal")).toBe(true);
  expect(out("Following up on your quote").has("proposal-follow-up")).toBe(true);
  for (const [note, id] of [
    ["Recap and proposal (after the call) sent", "discovery-recap"],
    ["Recap and proposal (after the call) noted as sent", "discovery-recap"],
    ["Proposal (no call) sent", "proposal"],
    ["Proposal (no call) noted as sent", "proposal"],
    ["Proposal follow-up noted as sent", "proposal-follow-up"],
    ["Quote (no call) noted as sent", "proposal"],
  ]) {
    expect(sentTemplates([], [{ note }]).has(id), note).toBe(true);
  }
});

test("next step: a stage email can be noted as sent another way, and a message as handled", () => {
  // The step names the template it sends, unless it's one that repeats.
  expect(next({ status: "contract-signed" }).once).toBe("booking-welcome");
  expect(next({ status: "proposal-sent", followUpAt: TODAY }, sent("proposal")).once).toBeUndefined();
  expect(next({ status: "proposal-sent" }, sent("proposal")).once).toBeUndefined();
  // A client's message waiting on an answer is settled by its Today row, not as an email sent.
  const reply = next({ status: "new-inquiry", lastInAt: "2026-11-23T15:00:00Z" });
  expect(reply).toMatchObject({ title: "Answer Avery", handled: "reply:2026-11-23T15:00:00Z" });
  expect(reply.once).toBeUndefined();
  // Noted as sent counts even when a recorded email of that template bounced.
  expect(
    sentTemplates([{ direction: "out", template: "booking-welcome", wentOut: false }], [
      { note: "Booking welcome noted as sent" },
    ]).has("booking-welcome"),
  ).toBe(true);
});

test("the invoice a client pays next: an overdue one, else an undated one (due now), else the one due first", () => {
  const docs = [
    own("invoice", { id: "balance", dueAt: "2027-05-01" }),
    own("invoice", { id: "retainer" }),
    own("invoice", { id: "prints", dueAt: "2026-12-10" }),
  ];
  expect(openInvoice({ documents: docs }, TODAY)?.id).toBe("retainer");
  expect(openInvoice({ documents: docs.filter((d) => d.id !== "retainer") }, TODAY)?.id).toBe("prints");
  expect(openInvoice({ documents: [...docs, own("invoice", { id: "late", dueAt: "2026-11-20" })] }, TODAY)?.id).toBe("late");
  expect(openInvoice({ documents: [own("invoice", { id: "paid", paidAt: "2026-11-01" })] }, TODAY)).toBeUndefined();
  // The booked step reads the same one: no due line for a retainer due now.
  expect(
    next(
      { status: "booked", documents: [own("contract"), own("invoice"), own("invoice", { dueAt: "2027-05-01" })] },
      sent("contract-deposit"),
    ),
  ).toMatchObject({ title: "Waiting on the signed contract and retainer", detail: "Mark the invoice paid when it comes in." });
});

test("sent templates: recorded ones that went out, and older emails by subject or by the activity log", () => {
  const sentIds = sentTemplates(
    [
      { direction: "out", template: "week-of", subject: "Anything", sentAt: "2026-11-20T15:00:00Z", wentOut: true },
      // A recorded send that bounced doesn't count, nor does its activity note.
      { direction: "out", template: "inquiry-reply", subject: "Your wedding inquiry", wentOut: false },
      // Sent before templates were recorded, with the subject as the template had it.
      { direction: "out", subject: "Your Smith Wedding gallery is ready", wentOut: true },
      { direction: "out", subject: "Re: Your wedding inquiry", wentOut: true },
      { direction: "out", subject: "Would you leave a review?", wentOut: false },
      { direction: "in", subject: "Thanks, you're booked for June 12", wentOut: true },
    ],
    [{ note: "Booking welcome sent" }, { note: "Inquiry reply sent" }, { note: "Updated by admin" }],
  );
  expect([...sentIds.keys()].sort()).toEqual(["booking-welcome", "gallery-delivery", "week-of"]);
  // With the studio day each went out, when the email says.
  expect(sentIds.get("week-of")).toBe("2026-11-20");
  expect(sentIds.get("booking-welcome")).toBe("");
});

// A fresh wedding project for one test, on a day of its own unless the test
// gives one, with its admin page. A test may name the client's address, the
// partner or the Cc list, which are written straight onto the project, so
// nothing goes to the client.
const newProject = async (request: APIRequestContext, tag: string, opts: NewProjectOptions = {}) => {
  const p = await createProject(request, `Page ${tag}`, { eventDate: freeDay(), ...opts });
  return { ...p, page: `/admin/projects/${p.id}` };
};

// A calendar day as the date field types it.
const typed = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
const nextStep = (page: Page) => page.getByRole("region", { name: "Next step" });
// The Messages tab's "Write email" bar, which opens and closes Compose.
const composeToggle = (page: Page) => page.getByRole("button", { name: "Write email", exact: true });
// Compose's Email body, once its editor has mounted (the bar open).
const emailBody = (page: Page) => editor(page, "Email body");

test("the header shows the facts, the stage and the next step, which opens Compose", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "header", { eventDate: "2027-06-12" });
  await patchProject(p.id, {
    guest_count: 120,
    payment_method: "zelle",
    locations: [{ label: "Stone Barn", address: "1 Farm Rd" }],
  });

  await page.goto(p.page);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const facts = page.locator("p").filter({ hasText: "Pays by Zelle" }).locator("span");
  await expect(facts).toHaveText(["Weddings", "Saturday, June 12, 2027", "Stone Barn", "120 guests", "Pays by Zelle"]);
  await expect(page.getByText("Step 1 of 10: Inquiry", { exact: true })).toBeVisible();
  const stages = page.getByRole("list", { name: "Stages" }).getByRole("listitem");
  await expect(stages).toHaveCount(10);
  // Each step's name keeps to its own column, at the narrowest width that shows
  // them too.
  const before = page.viewportSize()!;
  for (const width of [1280, 1024]) {
    await page.setViewportSize({ width, height: 768 });
    const past = await stages.evaluateAll((steps) => steps.filter((s) => s.scrollWidth > s.clientWidth).map((s) => s.textContent));
    expect(past, `${width}px`).toEqual([]);
  }
  await page.setViewportSize(before);
  await expect(page.getByRole("link", { name: "All projects", exact: true })).toHaveAttribute("href", "/admin/projects");
  await expect(nextStep(page)).toContainText("Reply to the inquiry");
  await expectFitsPhone(page);

  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .disableRules(["color-contrast"])
    .analyze();
  expect(scan.violations).toEqual([]);

  // The next step hands off to Compose, on the Messages tab, on its template,
  // with the bar open.
  await nextStep(page).getByRole("link", { name: "Draft a reply" }).click();
  await expect(page).toHaveURL(/compose=inquiry-reply/);
  await expect(page.getByRole("link", { name: "Messages", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("combobox", { name: "Email template" })).toHaveValue("inquiry-reply");
  await expect(page.getByRole("heading", { name: "Compose email" })).toBeInViewport();
});

test("tabs: each shows its part, and a Compose link with no tab opens Messages", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "tabs");
  const active = () => page.getByRole("navigation", { name: "Project" }).locator('[aria-current="page"]');

  await page.goto(p.page);
  await expect(active()).toHaveText("Overview");
  await expect(page.getByText("No inquiry message on this project.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Discovery call" })).toBeVisible();

  await page.goto(`${p.page}?tab=call`);
  await expect(active()).toHaveText("Call");
  await expect(page.getByText("My notes").first()).toBeVisible();

  // The tab alone starts Compose closed, behind its Write email bar.
  await page.goto(`${p.page}?tab=messages`);
  await expect(active()).toHaveText("Messages");
  await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("heading", { name: "Compose email" })).toBeHidden();
  await openComposeBar(page);
  await expect(page.getByRole("heading", { name: "Compose email" })).toBeVisible();

  await page.goto(`${p.page}?tab=links`);
  await expect(active()).toHaveText("Files");
  await expect(page.locator("#links").getByText(/Nothing here yet/)).toBeVisible();

  await page.goto(`${p.page}?tab=details`);
  await expect(active()).toHaveText("Details");
  await expect(page.getByRole("group", { name: "Shared with the client" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Private" }).getByLabel("Budget")).toBeVisible();
  // The private notes box is the activity log now, and the status lives in the header.
  await expect(page.getByLabel(/Internal notes/)).toHaveCount(0);
  await expect(page.locator("#a-status")).toHaveCount(0);

  await page.goto(`${p.page}?compose=proposal`);
  await expect(active()).toHaveText("Messages");
  await expect(page.getByRole("combobox", { name: "Email template" })).toHaveValue("proposal");
  await page.goto(`${p.page}?tab=nothing`);
  await expect(active()).toHaveText("Overview");
});

test("the header says who else is on the date on every tab, each a link, with this project's own hold until it's booked, and nothing once it's closed or its day has passed", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const day = freeDay();
  const p = await newProject(adminRequest, "taken day", { eventDate: day });
  const other = await newProject(adminRequest, "taken day other", { eventDate: day });
  const title = projectDisplayName({ clientName: other.name, serviceType: "weddings", eventDate: day });
  const until = shiftDay(studioToday(), { days: 5 });
  const line = page.getByText(/^This date:/);

  await patchProject(other.id, { status: "booked" });
  for (const tab of ["", "?tab=messages"]) {
    await page.goto(`${p.page}${tab}`);
    await expect(line).toHaveText(`This date: Booked: ${title}.`);
    await expect(line.getByRole("link", { name: title, exact: true })).toHaveAttribute("href", other.page);
  }
  expect(await axeViolations(page)).toEqual([]);

  // Its own hold is what its portal says, until the date is its own.
  await patchProject(p.id, { status: "proposal-sent", hold_until: until });
  await page.goto(p.page);
  await expect(line).toHaveText(
    `This date: Booked: ${title}. Their portal says it's held until ${formatHumanDate(until)}.`,
  );
  await patchProject(p.id, { documents: [linkDoc("c1", "contract")] });
  await page.reload();
  await expect(line).toHaveText(`This date: Booked: ${title}.`);

  // A lead that only holds it, by its client's first name.
  await patchProject(p.id, { status: "in-conversation", hold_until: null, documents: [] });
  await patchProject(other.id, { status: "proposal-sent", hold_until: until });
  await page.reload();
  await expect(line).toHaveText(`This date: Held for E2E until ${formatHumanDate(until)}.`);
  await expect(line.getByRole("link", { name: "E2E", exact: true })).toHaveAttribute("href", other.page);

  // Closed, or with the day behind them, there's nothing to say of it.
  const nothing = async () => {
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(line).toHaveCount(0);
  };
  await patchProject(p.id, { status: "lost" });
  await nothing();
  const past = shiftDay(day, { days: -20_000 });
  await patchProject(p.id, { status: "in-conversation", event_date: past });
  await patchProject(other.id, { status: "booked", event_date: past });
  await nothing();
});

test("a proposal is optional on the page: the Quote card names its link only when there is one, and Links starts on Contract", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "optional");
  await patchProject(p.id, { status: "in-conversation" });
  await page.goto(p.page);
  await expect(page.getByRole("heading", { name: "Quote", exact: true })).toBeVisible();
  await expect(page.getByText("No hold running")).toBeVisible();
  await expect(page.getByText("Proposal link")).toHaveCount(0);

  await page.goto(`${p.page}?tab=links`);
  const links = page.locator("#links");
  await expect(
    links.getByText(
      "Nothing here yet. Add the contract, invoice, highlights, gallery or film link below and the client finds it in their portal.",
    ),
  ).toBeVisible();
  const kind = links.getByLabel("Kind");
  await expect(kind).toHaveValue("contract");
  await expect(kind.getByRole("option").first()).toHaveText("Contract");
  await expect(kind.getByRole("option", { name: "Proposal", exact: true })).toHaveCount(1);

  await patchProject(p.id, {
    documents: [{ id: "pr", type: "proposal", label: "Our proposal", url: "https://links.example.com/pr", uploadedBy: "julian" }],
  });
  await page.goto(p.page);
  await expect(page.getByText("Proposal link")).toBeVisible();
  await expect(page.getByRole("link", { name: "Our proposal" }).first()).toBeVisible();
});

test("status: a pick waits for Save, then moves the tracker; closing asks first and clears the follow-up", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "status");
  await page.goto(p.page);

  // Moving through the list changes nothing until Save.
  await page.locator("#project-status").selectOption("booked");
  await page.locator("#project-status").selectOption("in-conversation");
  expect((await readProject(p.id, "status")).status).toBe("new-inquiry");
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await expect(page.getByText("Step 2 of 10: Call", { exact: true })).toBeVisible();
  await expect(nextStep(page)).toContainText("Add the contract and invoice");
  const moved = (await readProject(p.id, "status, status_history")) as {
    status: string;
    status_history: { status?: string; note?: string; changedAt?: string }[];
  };
  expect(moved.status).toBe("in-conversation");
  expect(moved.status_history.at(-1)).toMatchObject({ status: "in-conversation", note: "Updated by admin" });
  expect(moved.status_history.at(-1)?.changedAt).toBeTruthy();

  // Closing asks; saying no leaves it as it was.
  await patchProject(p.id, { follow_up_at: shiftDay(studioToday(), { days: 5 }), follow_up_note: "Check in" });
  await page.reload();
  await page.locator("#project-status").selectOption("lost");
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByRole("button", { name: "Save status" })).toBeVisible();
  expect((await readProject(p.id, "status")).status).toBe("in-conversation");
  // Cancel puts the pick back.
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator("#project-status")).toHaveValue("in-conversation");

  await page.locator("#project-status").selectOption("lost");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByText("Closed at Call", { exact: true })).toBeVisible();
  await expect(page.getByText("None set.")).toBeVisible();
  await expect(nextStep(page)).toContainText("Closed as lost");
  // The activity log lists the moves, newest first.
  await page.goto(`${p.page}?tab=details`);
  const log = page.getByRole("list", { name: "Activity" }).getByRole("listitem");
  await expect(log.nth(0)).toContainText("Lost");
  await expect(log.nth(1)).toContainText("In conversation");
  await expect(log.nth(1)).toContainText("Updated by admin");
  expect(await readProject(p.id, "status, follow_up_at, hold_until")).toEqual({
    status: "lost",
    follow_up_at: null,
    hold_until: null,
  });
});

test("follow-up: set, moved and cleared from the header, and a stale change is refused", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "follow");
  const week = shiftDay(studioToday(), { days: 7 });
  await page.goto(p.page);
  await expect(page.getByText("None set.")).toBeVisible();

  await page.getByRole("button", { name: "Set a follow-up" }).click();
  await page.locator("#follow-up-day").fill(typed(week));
  await page.getByLabel("What for (optional)").fill("Check in about the album");
  await page.getByRole("button", { name: "Save follow-up" }).click();
  await expect(page.getByText(`${formatHumanDate(week)}: Check in about the album`, { exact: true })).toBeVisible();
  expect(await readProject(p.id, "follow_up_at, follow_up_note")).toEqual({
    follow_up_at: week,
    follow_up_note: "Check in about the album",
  });

  // A send in another tab sets a different one; a change made against the
  // old one is refused, and the page shows the new one.
  const sendSet = shiftDay(studioToday(), { days: 6 });
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await patchProject(p.id, { follow_up_at: sendSet, follow_up_note: "Follow up on the proposal" });
  await page.locator("#follow-up-day").fill(typed(shiftDay(studioToday(), { days: 10 })));
  await page.getByRole("button", { name: "Save follow-up" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "That follow-up changed since this page loaded." }),
  ).toBeVisible();
  await expect(page.getByText(`${formatHumanDate(sendSet)}: Follow up on the proposal`, { exact: true })).toBeVisible();
  expect((await readProject(p.id, "follow_up_at")).follow_up_at).toBe(sendSet);

  // One set where the page saw none is refused the same way.
  const stale = await adminRequest.post("/api/admin/update", {
    data: { id: p.id, followUp: { at: week, expect: null } },
  });
  expect(stale.status()).toBe(409);

  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByText("None set.")).toBeVisible();
  expect((await readProject(p.id, "follow_up_at")).follow_up_at).toBeNull();
});

test("follow-up: one that's settled, or waiting on an answer, stays in the header with why and is never due", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "settled");
  const today = studioToday();
  const passed = shiftDay(today, { days: -1 });
  const CHECK = "Check the questionnaire came back";
  const shown = (day: string, note: string) => page.getByText(`${formatHumanDate(day)}: ${note}`, { exact: true });
  const overdue = page.getByText("Overdue", { exact: true });
  await patchProject(p.id, { status: "planning", follow_up_at: passed, follow_up_note: CHECK });
  await page.goto(p.page);
  await expect(shown(passed, CHECK)).toBeVisible();
  await expect(overdue).toBeVisible();

  // The answers come in: it stays in sight, settled.
  await patchProject(p.id, { questionnaire_snapshot: JSON.stringify({ fullName: p.name }) });
  await page.reload();
  await expect(page.getByText("Settled: the questionnaire is back.", { exact: true })).toBeVisible();
  await expect(shown(passed, CHECK)).toBeVisible();
  await expect(overdue).toHaveCount(0);

  // Changed to words of his own, it's due again. Then cleared.
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await expect(page.locator("#follow-up-day")).toHaveValue(typed(passed));
  const note = page.getByLabel("What for (optional)");
  await expect(note).toHaveValue(CHECK);
  await note.fill("Ask about the parking");
  await page.getByRole("button", { name: "Save follow-up" }).click();
  await expect(shown(passed, "Ask about the parking")).toBeVisible();
  await expect(page.getByText(/^Settled:/)).toHaveCount(0);
  await expect(overdue).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByText("None set.")).toBeVisible();
  expect(await readProject(p.id, "follow_up_at, follow_up_note")).toEqual({ follow_up_at: null, follow_up_note: null });

  // One waiting for their answer steps behind their message, then counts its
  // six days again from Julian's.
  const QUOTE = "Follow up on the quote";
  const lead = await newProject(adminRequest, "waiting");
  await patchProject(lead.id, { status: "proposal-sent", follow_up_at: today, follow_up_note: QUOTE });
  await addMessage(lead.id, { direction: "in", sentAt: new Date(Date.now() - 60_000).toISOString() });
  await page.goto(lead.page);
  await expect(page.getByText("Waiting on your reply first.", { exact: true })).toBeVisible();
  await expect(shown(today, QUOTE)).toBeVisible();
  await expect(page.getByText("Due today", { exact: true })).toHaveCount(0);
  await expect(nextStep(page)).toContainText("Answer E2E");
  await addMessage(lead.id, { direction: "out", sentAt: new Date().toISOString() });
  await page.reload();
  await expect(shown(shiftDay(today, { days: 6 }), QUOTE)).toBeVisible();
  await expect(page.getByText("Waiting on your reply first.", { exact: true })).toHaveCount(0);

  // Brought forward by hand, it keeps the day he picked.
  const sooner = shiftDay(today, { days: 2 });
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await page.locator("#follow-up-day").fill(typed(sooner));
  await page.getByRole("button", { name: "Save follow-up" }).click();
  await expect(shown(sooner, QUOTE)).toBeVisible();
  await page.reload();
  await expect(shown(sooner, QUOTE)).toBeVisible();
});

test("activity: a note is added and dated, after the notes kept before the log", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "notes");
  const history = (await readProject(p.id, "status_history")).status_history as unknown[];
  await patchProject(p.id, {
    status_history: [
      { kind: "note", from: "internal-notes", status: "new-inquiry", note: "Prefers email over calls" },
      ...history,
    ],
  });

  await page.goto(`${p.page}?tab=details`);
  const log = page.getByRole("list", { name: "Activity" });
  await expect(log.getByRole("listitem").last()).toContainText("Earlier notes");
  await expect(log.getByRole("listitem").last()).toContainText("Prefers email over calls");

  await page.getByLabel(/Add a note/).fill("Called, left a voicemail");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Added." })).toBeVisible();
  const first = log.getByRole("listitem").first();
  await expect(first).toContainText("Note");
  await expect(first).toContainText("Called, left a voicemail");
  await expect(first).toContainText(formatHumanDate(studioToday(), { month: "short" }).replace(/, \d{4}$/, ""));

  const saved = (await readProject(p.id, "status, status_history")) as {
    status: string;
    status_history: { kind?: string; note?: string; status?: string; changedAt?: string }[];
  };
  expect(saved.status_history.at(-1)).toMatchObject({
    kind: "note",
    note: "Called, left a voicemail",
    status: saved.status,
  });
  expect(saved.status_history.at(-1)?.changedAt).toBeTruthy();
});

test("a template sent from Compose is recorded, and its step clears", async ({ adminRequest, adminPage: page }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "weekof");
  const shoot = shiftDay(studioToday(), { days: 3 });
  await patchProject(p.id, { status: "scheduled", event_date: shoot });
  await page.goto(p.page);
  await expect(nextStep(page)).toContainText("Send the week-of email");

  const res = await adminRequest.post("/api/admin/send-email", {
    data: { projectId: p.id, templateId: "week-of", subject: "This week", body: "Hi,\n\nSee you soon.\n\nJulian" },
  });
  expect(res.status()).toBe(200);
  const { data } = await testStore()!
    .from("client_messages")
    .select("template")
    .eq("project_id", p.id);
  expect(data).toEqual([{ template: "week-of" }]);

  await page.reload();
  await expect(nextStep(page)).toContainText("Shoot in 3 days");
});

test("the session prep is the step from three weeks before the shoot, opens Compose on it, and Already sent moves past it", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const inDays = (days: number) => shiftDay(studioToday(), { days });
  const p = await newProject(adminRequest, "prep", { serviceType: "engagements-couples", eventDate: inDays(23) });
  await patchProject(p.id, { status: "scheduled" });
  await page.goto(p.page);
  await expect(nextStep(page)).toContainText("Shoot in 23 days");

  await patchProject(p.id, { event_date: inDays(14) });
  await page.reload();
  await expect(nextStep(page)).toContainText("Send the session prep");
  await expect(nextStep(page)).toContainText("The shoot is in 14 days.");
  await nextStep(page).getByRole("link", { name: "Write the email" }).click();
  await expect(page).toHaveURL(/compose=session-prep/);
  await expect(page.getByRole("combobox", { name: "Email template" })).toHaveValue("session-prep");

  await nextStep(page).getByRole("button", { name: "Already sent" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Noted as sent." })).toBeVisible();
  await expect(nextStep(page)).toContainText("Shoot in 14 days");
  expect(await notesOf(p.id)).toContain("Session prep (what to wear, where to meet) noted as sent");
  expect((await readProject(p.id, "status")).status).toBe("scheduled");
});

test("compose: an unsent email survives a tab change and a hand-off elsewhere, and a send starts afresh", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "draft");
  const tabs = page.getByRole("navigation", { name: "Project" });
  const template = page.getByRole("combobox", { name: "Email template" });
  // What the Email body holds, once its editor has mounted.
  const bodyText = async () => richText(await emailBody(page));

  await page.goto(`${p.page}?compose=proposal`);
  await writeRich(await emailBody(page), "Hi,\n\nA draft still being written.\n\nJulian");

  // A hand-off to another template opens afresh; Back shows the email again.
  await nextStep(page).getByRole("link", { name: "Draft a reply" }).click();
  await expect(template).toHaveValue("inquiry-reply");
  await expect.poll(bodyText).not.toContain("A draft still being written");
  await page.goBack();
  await expect(template).toHaveValue("proposal");
  await expect.poll(bodyText).toContain("A draft still being written");

  await tabs.getByRole("link", { name: "Overview" }).click();
  await expect(page.getByText("No inquiry message on this project.")).toBeVisible();

  // Back on Messages, by the tab or by Write email, the bar is open on the
  // email as it was left.
  await tabs.getByRole("link", { name: "Messages" }).click();
  await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(template).toHaveValue("proposal");
  await expect.poll(bodyText).toContain("A draft still being written");
  await tabs.getByRole("link", { name: "Overview" }).click();
  await expect(page.getByText("No inquiry message on this project.")).toBeVisible();
  await page.getByRole("link", { name: "Write email", exact: true }).click();
  await expect(page).toHaveURL(/\?tab=messages#compose$/);
  await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "true");
  await expect.poll(bodyText).toContain("A draft still being written");

  // Sent, it's gone: with nothing kept the bar starts closed, and Compose
  // opens afresh.
  await page.getByRole("button", { name: "Send to client" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sent to the client." })).toBeVisible(SEND_WAIT);
  await tabs.getByRole("link", { name: "Overview" }).click();
  await expect(page.getByText("No inquiry message on this project.")).toBeVisible();
  await tabs.getByRole("link", { name: "Messages" }).click();
  await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "false");
  await openComposeBar(page);
  await expect(template).toHaveValue("");
});

test("the inquiry reply opens with what they wrote and its assessment above Compose", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "inquiry");
  await patchProject(p.id, {
    inquiry_message: "We're planning a fall wedding at a vineyard.",
    ai_results: {
      triage: {
        result: {
          summary: "A fall vineyard wedding.",
          fit: "good",
          fitReason: "",
          urgency: "medium",
          urgencyReason: "",
          keyDetails: [],
        },
        at: new Date().toISOString(),
      },
    },
  });

  await page.goto(p.page);
  await nextStep(page).getByRole("link", { name: "Draft a reply" }).click();
  const panel = page.locator("#compose");
  await expect(panel.getByRole("heading", { name: "Their inquiry" })).toBeVisible();
  await expect(panel.getByText("We're planning a fall wedding at a vineyard.")).toBeVisible();
  await expect(panel.getByText("A fall vineyard wedding.")).toBeVisible();
  // Compose is already open on the reply, so the assessment doesn't offer it again.
  await expect(panel.getByRole("link", { name: "Draft a reply from this" })).toHaveCount(0);
  await expect(page.getByLabel("Extra instructions for the AI draft")).toHaveValue(/A fall vineyard wedding/);
});

test("overview: a checklist toward the shoot, then toward delivery, and a closed project shows where it stopped", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "overview");
  const doc = (id: string, type: string, more: Record<string, string> = {}) => ({
    id,
    type,
    label: type,
    url: `https://links.example.com/${id}`,
    uploadedBy: "julian",
    ...more,
  });
  const item = (label: string) => page.getByRole("listitem").filter({ hasText: label });
  await patchProject(p.id, {
    status: "booked",
    payment_method: "zelle",
    documents: [doc("c1", "contract"), doc("i1", "invoice", { dueAt: "2027-01-01", paidAt: "2026-11-20" })],
  });

  await page.goto(p.page);
  await expect(page.getByRole("heading", { name: "Toward the shoot" })).toBeVisible();
  await expect(item("Contract added")).toContainText(": done");
  await expect(item("Retainer paid")).toContainText(": done");
  await expect(item("How they'll pay")).toContainText("Zelle");
  await expect(item("Questionnaire back")).toContainText(": not yet");
  await expect(item("Timeline details sent")).toContainText(": not yet");

  await patchProject(p.id, {
    status: "delivered",
    documents: [
      doc("c1", "contract"),
      doc("i1", "invoice", { dueAt: "2027-01-01", paidAt: "2026-11-20" }),
      doc("g1", "gallery"),
    ],
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Toward delivery" })).toBeVisible();
  await expect(item("Gallery added")).toContainText(": done");
  await expect(item("Gallery email sent")).toContainText(": not yet");
  await expect(item("Invoices paid")).toContainText(": done");

  // Closed after booking: the tracker and the Overview stop at Reserving your date.
  const history = (await readProject(p.id, "status_history")).status_history as unknown[];
  await patchProject(p.id, {
    status: "archived",
    status_history: [...history, { status: "booked" }, { status: "archived" }],
  });
  await page.reload();
  await expect(page.getByText("Closed at Reserving your date", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Toward the shoot" })).toBeVisible();
});

test("overview: toward delivery, the gallery and the full film are each ticked where the project owes one or has one on it", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "overview films", { serviceType: "wedding-films" });
  const ticks = page
    .locator("section section")
    .filter({ has: page.getByRole("heading", { name: "Toward delivery" }) })
    .getByRole("listitem");
  // The ticks above the invoices and the review, with these links on.
  const reads = async (columns: Record<string, unknown>, on: string[], expected: string[]) => {
    await patchProject(p.id, {
      status: "editing",
      ...columns,
      documents: on.map((type) => ({
        id: type,
        type,
        label: type,
        url: `https://links.example.com/${type}`,
        uploadedBy: "julian",
      })),
    });
    await page.goto(p.page);
    await expect(ticks).toHaveCount(expected.length + 2);
    for (const [i, words] of expected.entries()) await expect(ticks.nth(i)).toContainText(words);
    await expect(ticks.nth(expected.length)).toContainText("Invoices");
    await expect(ticks.last()).toContainText("Review asked for");
  };
  const photos = ["Highlights added: not yet", "Gallery added: not yet", "Gallery email sent: not yet"];

  // A film alone, then with a gallery added to it.
  const film = { package: "Story Film" };
  await reads(film, [], ["Highlight film added: not yet", "Full film added: not yet", "Full film email sent: not yet"]);
  await reads(film, ["highlight-film", "gallery"], [
    "Highlights added: not yet",
    "Highlight film added: done",
    "Gallery added: done",
    "Gallery email sent: not yet",
    "Full film added: not yet",
    "Full film email sent: not yet",
  ]);
  // A Solo Hybrid owes both from the start.
  await reads({ package: "Solo Hybrid" }, ["highlights"], [
    "Highlights added: done",
    "Highlight film added: not yet",
    "Gallery added: not yet",
    "Gallery email sent: not yet",
    "Full film added: not yet",
    "Full film email sent: not yet",
  ]);
  // Photos alone list no film, until one is added to them.
  await reads({ service_type: "weddings", package: "Silver" }, [], photos);
  await reads({}, ["highlight-film"], [photos[0], "Highlight film added: done", ...photos.slice(1)]);
});

test("details: a service Studio no longer has is listed by its title, never its slug, and stays when something else is saved", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "service gone");
  // One added in Studio and taken out since, with a package of its own.
  await patchProject(p.id, { service_type: "vineyard-weekends", package: "Harvest Table" });
  await page.goto(`${p.page}?tab=details`);
  const service = page.locator("#a-service");
  const shown = () => service.evaluate((box: HTMLSelectElement) => box.selectedOptions[0]?.textContent);
  expect(await shown()).toBe("Vineyard Weekends");
  await expect(page.locator("#a-package")).toHaveValue("Harvest Table");
  await expect(page.getByRole("main")).not.toContainText("vineyard-weekends");
  // It can be left and gone back to.
  await service.selectOption({ label: "Weddings" });
  await service.selectOption({ label: "Vineyard Weekends" });
  await page.locator("#a-package").selectOption("");
  await page.locator("#a-name").fill("Avery Lane");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(async () => (await readProject(p.id, "client_name")).client_name).toBe("Avery Lane");
  expect(await readProject(p.id, "service_type")).toEqual({ service_type: "vineyard-weekends" });
  expect(await shown()).toBe("Vineyard Weekends");
});

test("overview: where their answers name another date or package than the project, a line says so until the two agree or it closes", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const day = freeDay();
  const wrote = shiftDay(day, { days: 2 });
  const p = await newProject(adminRequest, "apart", { eventDate: day });
  const date = page.getByText(
    `They wrote ${formatHumanDate(wrote)} for the date. The project still says ${formatHumanDate(day)}.`,
    { exact: true },
  );
  const pkg = page.getByText("They wrote Essentials for the package. The project still says Premium.", { exact: true });
  const shows = async (columns: Record<string, unknown>, lines: { date: number; pkg: number }) => {
    await patchProject(p.id, columns);
    await page.goto(p.page);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(date).toHaveCount(lines.date);
    await expect(pkg).toHaveCount(lines.pkg);
  };
  await shows(
    {
      status: "booked",
      package: "Premium",
      questionnaire_snapshot: JSON.stringify({ fullName: p.name, eventDate: wrote, package: "Essentials" }),
    },
    { date: 1, pkg: 1 },
  );
  // Each goes once the project says what they wrote, however it's written.
  await shows({ event_date: formatHumanDate(wrote) }, { date: 0, pkg: 1 });
  await shows({ package: "Essentials" }, { date: 0, pkg: 0 });
  // A closed project has nothing left to settle.
  await shows({ event_date: day, package: "Premium" }, { date: 1, pkg: 1 });
  await shows({ status: "archived" }, { date: 0, pkg: 0 });

  // Dismissed where the project is right, each goes alone and stays gone, until
  // either of the two it was about changes.
  await shows({ status: "booked" }, { date: 1, pkg: 1 });
  const dismiss = (line: typeof date) => line.locator("xpath=following-sibling::button[.='Dismiss']");
  await expect(dismiss(date)).toHaveAccessibleDescription(/for the date/);
  // From the keyboard, the focus goes on to the next line's Dismiss, and to
  // what was done once no line is left.
  await dismiss(date).press("Enter");
  const dismissed = page.getByRole("status").filter({ hasText: "Dismissed. It comes back if either one changes." });
  await expect(dismissed).toBeVisible();
  await expect(date).toHaveCount(0);
  await expect(pkg).toHaveCount(1);
  await expect(dismiss(pkg)).toBeFocused();
  await dismiss(pkg).press("Enter");
  await expect(pkg).toHaveCount(0);
  await expect(page.locator("#apart-status").filter({ has: dismissed })).toBeFocused();
  await expect(page.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
  await shows({ status: "planning" }, { date: 0, pkg: 0 });
  await shows({ package: "Silver" }, { date: 0, pkg: 0 });
  await expect(page.getByText("They wrote Essentials for the package. The project still says Silver.", { exact: true })).toBeVisible();
  const later = shiftDay(day, { days: 5 });
  await shows({ questionnaire_snapshot: JSON.stringify({ fullName: p.name, eventDate: later, package: "Essentials" }) }, { date: 0, pkg: 0 });
  await expect(page.getByText(`They wrote ${formatHumanDate(later)} for the date.`)).toBeVisible();
});

// Questionnaire answers that came without the project's link onto a project
// that already had answers are held for review, in their own columns. A
// panel heads the Overview's questionnaire, above the project's own answers:
// when they came, which of the project's own details an Accept changes, their
// plan PDF and the answers' files through the file route, and Accept and
// Discard, each asked first. Both claim the set by the time the page read, so
// a newer set is never acted on by mistake.
const HELD = "/api/admin/questionnaire/held";
const STALE = "Newer answers came in. Reload the page.";
const HANDLED = "These answers were already handled. Reload the page.";
const heldColumns = (answers: Record<string, unknown>, pdf: string | null, at: string) => ({
  questionnaire_pending: JSON.stringify(answers),
  questionnaire_pending_service: "weddings",
  questionnaire_pending_at: at,
  questionnaire_pending_pdf: pdf,
});
const heldDay = (at: string) => formatHumanDate(at, { timeZone: STUDIO_TIME_ZONE });
const notesOf = async (id: string) =>
  ((await readProject(id, "status_history")).status_history as { note?: string }[]).map((h) => h.note);

test("held answers: the route is the owner's, a bad body is refused, and nothing held is a 409", async ({
  keyless,
  adminRequest,
}) => {
  const body = { id: "00000000-0000-0000-0000-000000000000", action: "accept", at: new Date().toISOString() };
  const signedOut = await keyless.post(HELD, { headers: { "x-forwarded-for": "10.99.22.1" }, data: body });
  expect(signedOut.status()).toBe(401);
  for (const bad of [{ ...body, action: "keep" }, { id: body.id, action: "discard" }, { ...body, at: "" }]) {
    expect((await adminRequest.post(HELD, { data: bad })).status(), JSON.stringify(bad)).toBe(400);
  }
  // Nothing held there, or a time that isn't one: nothing to claim, so
  // already handled.
  for (const data of [body, { ...body, action: "discard" }, { ...body, at: "not a time" }]) {
    const res = await adminRequest.post(HELD, { data });
    expect(res.status(), JSON.stringify(data)).toBe(409);
    expect(await res.json()).toEqual({ error: HANDLED });
  }
});

test("held answers: a panel above the project's own answers, Discard and Accept each asked first, and a newer set never acted on", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "held answers");
  const heldPdf = uniqueFile("client-plans/", "wedding-day-plan.pdf");
  const heldPhoto = uniqueFile("questionnaires/weddings/", "held.png");
  await fakes.seedBlob({ url: heldPdf });
  const own = JSON.stringify({ fullName: "E2E Page held answers", gettingReady: "No" });
  const answers = {
    fullName: "E2E Page held answers",
    email: p.email,
    gettingReady: "Yes",
    inspirationFiles: JSON.stringify([{ url: heldPhoto, name: "held.png", size: 1 }]),
  };
  const at = new Date(Date.now() - 60_000).toISOString();
  await patchProject(p.id, { status: "booked", questionnaire_snapshot: own, ...heldColumns(answers, heldPdf, at) });
  const storedAt = async () => (await readProject(p.id, "questionnaire_pending_at")).questionnaire_pending_at;
  const firstAt = await storedAt();

  await page.goto(p.page);
  const panel = page.locator("#held-answers");
  // The line after a success, below the panel.
  const status = page.locator("#held-answers-status");
  await expect(panel.getByRole("heading", { name: "Answers held for review" })).toBeVisible();
  await expect(panel).toContainText(`These came on ${heldDay(at)} without the project's link`);
  await expect(panel.getByRole("link", { name: "Wedding Day Plan (held)" })).toHaveAttribute("href", fileHref(p.id, heldPdf));
  // It heads the questionnaire, above the project's own answers.
  const heldTop = (await panel.boundingBox())?.y ?? Infinity;
  const ownTop = (await page.getByText("Your answers", { exact: true }).boundingBox())?.y ?? -Infinity;
  expect(heldTop).toBeLessThan(ownTop);
  // The answers, read with their questionnaire, each file through the file route.
  await panel.getByText("The held answers", { exact: true }).click();
  await expect(panel.getByText("Would you like getting-ready coverage?")).toBeVisible();
  await expect(panel.getByRole("link", { name: "held.png" })).toHaveAttribute("href", fileHref(p.id, heldPhoto));
  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).disableRules(["color-contrast"]).analyze();
  expect(scan.violations).toEqual([]);

  // Discard asks first; saying no changes nothing.
  const asked: string[] = [];
  page.once("dialog", (d) => {
    asked.push(d.message());
    void d.dismiss();
  });
  await panel.getByRole("button", { name: "Discard", exact: true }).click();
  await expect.poll(() => asked.length).toBe(1);
  await expect(panel).toBeVisible();
  expect(await storedAt()).toBe(firstAt);
  expect(asked[0]).toBe("Discard these answers? They and their PDF are deleted. This can't be undone.");

  // Said yes: cleared, the project's own answers kept, the PDF deleted, the
  // log noting it, and the line, focused, outlasting the panel.
  page.once("dialog", (d) => void d.accept());
  await panel.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(status.getByRole("status")).toHaveText("Discarded. The project's answers are as they were.");
  await expect(status).toBeFocused();
  await expect(panel).toHaveCount(0);
  await expect(status.getByRole("status")).toBeVisible();
  expect(
    await readProject(
      p.id,
      "status, questionnaire_snapshot, questionnaire_pending, questionnaire_pending_service, questionnaire_pending_at, questionnaire_pending_pdf",
    ),
  ).toEqual({
    status: "booked",
    questionnaire_snapshot: own,
    questionnaire_pending: null,
    questionnaire_pending_service: null,
    questionnaire_pending_at: null,
    questionnaire_pending_pdf: null,
  });
  expect((await fakes.blobs()).map((f) => f.url)).not.toContain(heldPdf);
  expect(await notesOf(p.id)).toContain(`Answers held on ${heldDay(at)} discarded.`);

  // A set held again; newer answers replace it after the page was drawn, so
  // Accept is refused and nothing changes.
  const acceptedPdf = uniqueFile("client-plans/", "wedding-day-plan.pdf");
  await patchProject(p.id, heldColumns(answers, acceptedPdf, new Date(Date.now() - 30_000).toISOString()));
  await page.reload();
  await expect(panel).toBeVisible();
  const newer = new Date().toISOString();
  await patchProject(p.id, { questionnaire_pending_at: newer });
  page.once("dialog", (d) => void d.accept());
  await panel.getByRole("button", { name: "Accept", exact: true }).click();
  // Why it didn't work shows in the panel, beside its buttons.
  await expect(panel.getByRole("alert")).toHaveText(STALE);
  await expect(status).toBeEmpty();
  expect(await readProject(p.id, "status, questionnaire_snapshot")).toEqual({ status: "booked", questionnaire_snapshot: own });
  expect(Date.parse(String(await storedAt()))).toBe(Date.parse(newer));

  // Reloaded, Accept asks first, then joins the set to the project's answers
  // as a trusted submit would: a booked project moved to planning, a new plan
  // PDF of them all listed under its plan's name in place of the set's own,
  // and a note in the log.
  await page.reload();
  page.once("dialog", (d) => {
    asked.push(d.message());
    void d.accept();
  });
  await panel.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(status.getByRole("status")).toHaveText("Accepted. They're in the project's answers now.");
  await expect(status).toBeFocused();
  expect(asked.at(-1)).toBe(
    "Accept these answers? They're added to the project's answers and details, replacing any that differ, and a booked project moves to planning.",
  );
  await expect(panel).toHaveCount(0);
  const accepted = (await readProject(p.id, "status, questionnaire_snapshot, questionnaire_pending_at, documents")) as {
    status: string;
    questionnaire_snapshot: string;
    questionnaire_pending_at: string | null;
    documents: { type?: string; label?: string; url?: string }[];
  };
  expect(accepted).toMatchObject({ status: "planning", questionnaire_pending_at: null });
  expect(JSON.parse(accepted.questionnaire_snapshot)).toEqual({ ...JSON.parse(own), ...answers });
  const plans = accepted.documents.filter((d) => d.type === "questionnaire-pdf");
  expect(plans).toEqual([expect.objectContaining({ label: "Wedding Day Plan" })]);
  expect(plans[0].url).not.toBe(acceptedPdf);
  expect(await notesOf(p.id)).toContain(`Answers held on ${heldDay(newer)} accepted.`);

  // A set with no plan PDF: Discard asks without naming one.
  await patchProject(p.id, heldColumns(answers, null, new Date().toISOString()));
  await page.reload();
  page.once("dialog", (d) => {
    asked.push(d.message());
    void d.dismiss();
  });
  await panel.getByRole("button", { name: "Discard", exact: true }).click();
  await expect.poll(() => asked.at(-1)).toBe("Discard these answers? They're deleted. This can't be undone.");
  await expect(panel).toBeVisible();
});

// The lines under "Accept also changes:" in the held panel.
const heldList = (page: Page) =>
  page
    .locator("#held-answers")
    .getByText("Accept also changes:", { exact: true })
    .locator("xpath=..")
    .getByRole("listitem");

test("held answers: the panel lists each of the project's own details an Accept changes, a blank one filled included, and Accept changes those", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const day = freeDay();
  const wrote = shiftDay(day, { days: 2 });
  const p = await newProject(adminRequest, "held changes", { eventDate: day });
  const answers = {
    fullName: p.name,
    email: p.email,
    partnerFullName: "E2E Lane",
    eventDate: wrote,
    guestCount: "120",
  };
  await patchProject(p.id, {
    status: "booked",
    partner_name: "E2E Lane",
    questionnaire_snapshot: JSON.stringify({ fullName: p.name, gettingReady: "No" }),
    ...heldColumns(answers, null, new Date(Date.now() - 60_000).toISOString()),
  });
  await page.goto(p.page);
  const panel = page.locator("#held-answers");
  // The partner's name is the same, so it isn't among them.
  await expect(heldList(page)).toHaveText([
    `Date: from ${formatHumanDate(day)} to ${formatHumanDate(wrote)}`,
    "Guest count: from blank to 120",
  ]);
  expect(await axeViolations(page)).toEqual([]);

  page.once("dialog", (d) => void d.accept());
  await panel.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(page.locator("#held-answers-status").getByRole("status")).toContainText(
    "Accepted. They're in the project's answers now.",
  );
  await expect(panel).toHaveCount(0);
  expect(await readProject(p.id, "event_date, guest_count, partner_name")).toEqual({
    event_date: wrote,
    guest_count: 120,
    partner_name: "E2E Lane",
  });
  expect(await notesOf(p.id)).toContain(
    `Changed by the accepted answers. Date was ${formatHumanDate(day)} on the project, now ${formatHumanDate(wrote)}.`,
  );

  // The same answers held again change none of them, so there's no list.
  await patchProject(p.id, heldColumns(answers, null, new Date().toISOString()));
  await page.reload();
  await expect(panel.getByRole("heading", { name: "Answers held for review" })).toBeVisible();
  await expect(panel.getByText("Accept also changes:")).toHaveCount(0);
});

test("Already sent moves the project on as the email would, and Mark handled settles a message", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "already");
  await patchProject(p.id, {
    status: "in-conversation",
    event_date: shiftDay(studioToday(), { days: 120 }),
    documents: [{ id: "pr", type: "proposal", label: "Proposal", url: "https://links.example.com/pr", uploadedBy: "julian" }],
  });
  // An email started in Compose on that template, then sent from Gmail.
  await page.goto(`${p.page}?compose=proposal`);
  await writeRich(await emailBody(page), "Hi,\n\nStarted here, sent from Gmail.\n\nJulian");
  await expect(nextStep(page)).toContainText("Send the proposal");
  await nextStep(page).getByRole("button", { name: "Already sent" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Noted as sent." })).toBeVisible();
  // The quote moved the project to Quote sent, as sending it would have.
  await expect(page.getByText(/^Step \d+ of \d+: Quote$/)).toBeVisible();
  await expect(nextStep(page)).toContainText("Waiting on E2E's answer");
  const moved = (await readProject(p.id, "status, status_history")) as {
    status: string;
    status_history: { status?: string; note?: string }[];
  };
  expect(moved.status).toBe("proposal-sent");
  expect(moved.status_history.at(-1)).toMatchObject({ status: "proposal-sent", note: "Quote (no call) noted as sent" });
  // The follow-up the proposal sets, as sending it would have.
  expect((await readProject(p.id, "follow_up_at")).follow_up_at).toBe(shiftDay(studioToday(), { days: 6 }));
  // The email left in Compose went another way: nothing is kept, so the
  // Messages tab starts the bar closed, and Compose opens afresh.
  const tabs = page.getByRole("navigation", { name: "Project" });
  await tabs.getByRole("link", { name: "Overview" }).click();
  await expect(page.getByRole("heading", { name: "Quote", exact: true })).toBeVisible();
  await tabs.getByRole("link", { name: "Messages" }).click();
  await expect(composeToggle(page)).toHaveAttribute("aria-expanded", "false");
  await openComposeBar(page);
  await expect(page.getByRole("combobox", { name: "Email template" })).toHaveValue("");
  const emptied = await emailBody(page);
  await expect.poll(() => richText(emptied)).toBe("");

  // A stage email that moves no status (set by hand past it) is noted on its
  // own, and the welcome settles the proposal's follow-up.
  await patchProject(p.id, { status: "contract-signed" });
  await page.reload();
  await expect(nextStep(page)).toContainText("Send the booking welcome");
  await nextStep(page).getByRole("button", { name: "Already sent" }).click();
  await expect(nextStep(page)).toContainText("Planning starts about two months before the shoot");
  const noted = (await readProject(p.id, "status_history")).status_history as { kind?: string; note?: string }[];
  expect(noted.at(-1)).toMatchObject({ kind: "note", note: "Booking welcome noted as sent" });
  expect(await readProject(p.id, "follow_up_at, follow_up_note")).toEqual({ follow_up_at: null, follow_up_note: null });

  // A client's message answered another way is marked handled, here and on Today.
  const wrote = new Date().toISOString();
  await addMessage(p.id, { direction: "in", sentAt: wrote });
  await page.reload();
  await expect(nextStep(page)).toContainText("Answer E2E");
  await nextStep(page).getByRole("button", { name: "Mark handled" }).click();
  await expect(nextStep(page)).toContainText("Planning starts about two months before the shoot");
  const dismissed = (await readProject(p.id, "today_dismissed")).today_dismissed as Record<string, string>;
  expect(Object.entries(dismissed).some(([k, v]) => k.startsWith("reply:") && v === "handled")).toBe(true);
});

test("Already sent on a date someone else has moves the project on with its follow-up, starts no hold, and leaves one that's running", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const day = freeDay();
  const other = await newProject(adminRequest, "quoted day other", { eventDate: day });
  await patchProject(other.id, { status: "booked" });
  const until = shiftDay(studioToday(), { days: 5 });
  for (const hold of [null, until]) {
    const p = await newProject(adminRequest, `quoted day ${hold ? "held" : "open"}`, { eventDate: day });
    await patchProject(p.id, {
      status: "in-conversation",
      hold_until: hold,
      documents: [linkDoc("pr", "proposal")],
    });
    await page.goto(p.page);
    await expect(page.getByText(/^This date:/)).toContainText("Booked: ");
    await expect(nextStep(page)).toContainText("Send the proposal");
    await nextStep(page).getByRole("button", { name: "Already sent" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Noted as sent." })).toBeVisible();
    await expect(nextStep(page)).toContainText("Waiting on E2E's answer");
    expect(await readProject(p.id, "status, hold_until, follow_up_at, follow_up_note")).toEqual({
      status: "proposal-sent",
      hold_until: hold,
      follow_up_at: shiftDay(studioToday(), { days: 6 }),
      follow_up_note: "Follow up on the quote",
    });
  }
});

test("a proposal follow-up after the hold ran out settles Today's row about it", async ({ adminRequest }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "holdrow");
  const ended = shiftDay(studioToday(), { days: -2 });
  await patchProject(p.id, { status: "proposal-sent", hold_until: ended });
  const res = await adminRequest.post("/api/admin/send-email", {
    data: { projectId: p.id, templateId: "proposal-follow-up", subject: "Following up", body: "Hi,\n\nChecking in.\n\nJulian" },
  });
  expect(res.status()).toBe(200);
  expect((await readProject(p.id, "today_dismissed")).today_dismissed).toMatchObject({ [`hold:${ended}`]: "handled" });
});

test("compose: a template picked brings back its unsent email, and sending another leaves it kept", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "keep");
  const tabs = page.getByRole("navigation", { name: "Project" });
  const template = page.getByRole("combobox", { name: "Email template" });
  const bodyText = async () => richText(await emailBody(page));

  await page.goto(`${p.page}?tab=messages`);
  await openComposeBar(page);
  const body = await emailBody(page);
  await template.selectOption("proposal");
  await expect.poll(bodyText).toContain("As promised, here are the details for");
  await writeRich(body, "Hi,\n\nThe proposal, in my words.\n\nJulian");

  // Looking at another template shows its fill; picking Proposal again
  // brings the email back.
  await template.selectOption("planning-kickoff");
  await expect.poll(bodyText).not.toContain("The proposal, in my words");
  await template.selectOption("proposal");
  await expect.poll(bodyText).toContain("The proposal, in my words");

  // A hand-off to the same template, from where it was started, shows it too.
  await patchProject(p.id, {
    status: "in-conversation",
    documents: [{ id: "pr", type: "proposal", label: "Proposal", url: "https://links.example.com/pr", uploadedBy: "julian" }],
  });
  await tabs.getByRole("link", { name: "Overview" }).click();
  await expect(page.getByText("No inquiry message on this project.")).toBeVisible();
  await expect(nextStep(page)).toContainText("Send the proposal");
  await nextStep(page).getByRole("link", { name: "Write the email" }).click();
  await expect.poll(bodyText).toContain("The proposal, in my words");

  // Open on a hand-off, Write email goes to the tab, which shows the email kept.
  await page.getByRole("link", { name: "Write email", exact: true }).click();
  await expect(page).toHaveURL(/\?tab=messages#compose$/);
  await expect.poll(bodyText).toContain("The proposal, in my words");

  // Another email, sent as it was filled, leaves the proposal kept.
  await template.selectOption("discovery-invite");
  await page.getByRole("button", { name: "Send to client" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sent to the client." })).toBeVisible(SEND_WAIT);
  await tabs.getByRole("link", { name: "Overview" }).click();
  await expect(page.getByText("No inquiry message on this project.")).toBeVisible();
  await tabs.getByRole("link", { name: "Messages" }).click();
  await expect(template).toHaveValue("proposal");
  await expect.poll(bodyText).toContain("The proposal, in my words");
});

test("an email the client marked as spam still counts as sent", async ({ adminRequest, adminPage: page }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "spam");
  await patchProject(p.id, { status: "scheduled", event_date: shiftDay(studioToday(), { days: 3 }) });
  const res = await adminRequest.post("/api/admin/send-email", {
    data: { projectId: p.id, templateId: "week-of", subject: "This week", body: "Hi,\n\nSee you soon.\n\nJulian" },
  });
  const { id: resendId } = await res.json();
  expect(resendId).toBeTruthy();
  const complained = {
    type: "email.complained",
    created_at: new Date().toISOString(),
    data: { email_id: resendId, created_at: new Date().toISOString(), from: "", to: [], subject: "" },
  };
  expect((await adminRequest.post("/api/email/webhook", signedWebhook(complained))).status()).toBe(200);
  const { data } = await testStore()!.from("client_messages").select("status").eq("project_id", p.id);
  expect(data).toEqual([{ status: "complained" }]);

  await page.goto(p.page);
  await expect(nextStep(page)).toContainText("Shoot in 3 days");
});

test("compose: with no template, a plain email is written and sent, and moves nothing", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "plain");
  await page.goto(`${p.page}?tab=messages`);
  await openComposeBar(page);
  await expect(page.getByRole("combobox", { name: "Email template" })).toHaveValue("");
  await page.getByLabel("Subject").fill("About Saturday");
  await writeRich(await emailBody(page), "Hi,\n\nYes, the garden works.\n\nJulian");
  await page.getByRole("button", { name: "Send to client" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sent to the client." })).toBeVisible(SEND_WAIT);
  const { data } = await testStore()!.from("client_messages").select("template, subject").eq("project_id", p.id);
  expect(data).toEqual([{ template: null, subject: "About Saturday" }]);
  expect((await readProject(p.id, "status")).status).toBe("new-inquiry");
});

test("compose: the questionnaire reminder says when there's nothing to remind them of: the answers are in, or the service has no questionnaire", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "reminder");
  const warnings = page.getByRole("list", { name: "Before you send" });
  const template = page.getByRole("combobox", { name: "Email template" });
  const reminder = async (address: string) => {
    // From another page: the same address again, with its hash, doesn't reload.
    await page.goto("/admin/projects");
    await page.goto(`${address}?compose=questionnaire-reminder#compose`);
    await emailBody(page);
    await expect(template).toHaveValue("questionnaire-reminder");
  };
  await patchProject(p.id, { status: "planning" });
  await reminder(p.page);
  await expect(warnings).toHaveCount(0);

  await patchProject(p.id, { questionnaire_snapshot: JSON.stringify({ fullName: p.name }) });
  await reminder(p.page);
  await expect(warnings.getByRole("listitem")).toHaveText(["Their answers are already in."]);
  // No other email has anything to say of it.
  await template.selectOption("planning-kickoff");
  await expect(warnings).toHaveCount(0);

  const without = await newProject(adminRequest, "reminder none", { serviceType: "real-estate" });
  await reminder(without.page);
  await expect(warnings.getByRole("listitem")).toHaveText(["This service has no questionnaire."]);
});

test("compose: a kickoff left unsent says the answers are in once they come back, while it still asks for them", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "kickoff unsent");
  await patchProject(p.id, { status: "contract-signed", event_date: shiftDay(studioToday(), { days: 50 }) });
  const warnings = page.getByRole("list", { name: "Before you send" });
  const tab = (name: string) => page.getByRole("navigation", { name: "Project" }).getByRole("link", { name });
  await page.goto(`${p.page}?compose=planning-kickoff#compose`);
  await appendRich(await emailBody(page), "One more thing, from me.");
  await expect(warnings).toHaveCount(0);

  // They come back while the page stays open.
  await tab("Overview").click();
  await expect(page).not.toHaveURL(/tab=messages|compose=/);
  await patchProject(p.id, { questionnaire_snapshot: JSON.stringify({ fullName: p.name }) });
  await tab("Messages").click();
  const body = await emailBody(page);
  await expect.poll(() => richText(body)).toContain("One more thing, from me.");
  await expect(warnings.getByRole("listitem")).toHaveText(["Their answers are already in, and this email still asks for them."]);
});

test("status: moving a closed project to another closed status asks before clearing its follow-up", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "closed");
  await patchProject(p.id, {
    status: "lost",
    follow_up_at: shiftDay(studioToday(), { days: 10 }),
    follow_up_note: "Check back in March",
  });
  await page.goto(p.page);

  await page.locator("#project-status").selectOption("archived");
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByRole("button", { name: "Save status" })).toBeVisible();
  expect(await readProject(p.id, "status, follow_up_note")).toEqual({ status: "lost", follow_up_note: "Check back in March" });

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByText("None set.")).toBeVisible();
  expect(await readProject(p.id, "status, follow_up_at")).toEqual({ status: "archived", follow_up_at: null });

  // With nothing to clear, it saves without asking.
  page.once("dialog", () => {
    throw new Error("No question was expected.");
  });
  await page.locator("#project-status").selectOption("declined");
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  expect((await readProject(p.id, "status")).status).toBe("declined");
});

test("compose: on a conversation a template goes under its subject, and New subject starts another", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "new subject");
  const first = await adminRequest.post("/api/admin/send-email", {
    data: { projectId: p.id, subject: "Your wedding inquiry", body: "Hi,\n\nThanks for writing.\n\nJulian" },
  });
  expect(first.status()).toBe(200);

  await page.goto(`${p.page}?tab=messages`);
  await openComposeBar(page);
  const panel = page.locator("#compose");
  const subject = panel.getByRole("textbox", { name: "Subject", exact: true });
  const newSubject = panel.getByRole("checkbox", { name: /^New subject/ });
  const body = await editor(panel, "Email body");
  // The conversation's subject, read-only, with the switch off.
  await expect(subject).toHaveValue("Re: Your wedding inquiry");
  await expect(subject).toHaveAttribute("readonly", "");
  await expect(newSubject).not.toBeChecked();
  // A template keeps it. Picking before the page has woken up is lost (and
  // leaves the pick showing), so it's picked afresh until it takes.
  const template = panel.getByRole("combobox", { name: "Email template" });
  await expect(async () => {
    await template.selectOption("");
    await template.selectOption("discovery-invite");
    await expect.poll(() => richText(body), { timeout: 1_000 }).toContain("A quick 15-20 minute call");
  }).toPass();
  await expect(subject).toHaveValue("Re: Your wedding inquiry");

  // New subject on: the template's own subject, to edit.
  await newSubject.check();
  await expect(subject).toHaveValue(/^A quick call about your /);
  await expect(subject).toBeEditable();
  const own = await subject.inputValue();
  await panel.getByRole("button", { name: "Send to client" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Sent to the client." })).toBeVisible(SEND_WAIT);
  await expect(panel.getByText(/^Sent as/)).toHaveCount(0);

  // It went under the template's subject, which is the conversation's now.
  expect(sentTo(await fakes.calls("resend"), p.email).map((c) => c.body?.subject)).toEqual(["Your wedding inquiry", own]);
  const { data } = await testStore()!
    .from("client_messages")
    .select("subject, template")
    .eq("project_id", p.id)
    .order("created_at");
  expect(data).toEqual([
    { subject: "Your wedding inquiry", template: null },
    { subject: own, template: "discovery-invite" },
  ]);
  await expect(subject).toHaveValue(`Re: ${own}`);
  await expect(subject).toHaveAttribute("readonly", "");
  await expect(newSubject).not.toBeChecked();
});

test("a held email from the client is the next step, Mark handled settles it, and It's from confirms it", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "held");
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const opening = await addMessage(p.id, {
    direction: "out",
    subject: "Your wedding inquiry",
    body: "Hi,\n\nThanks for writing.",
    sentAt: ago(30),
  });
  // Only a held message can be confirmed: Julian's own email can't. (The
  // first answer can wait on the route being built in development.)
  const refused = await adminRequest.post("/api/admin/messages", {
    data: { action: "confirm", projectId: p.id, messageId: opening },
    timeout: 60_000,
  });
  expect(refused.status()).toBe(404);
  expect((await refused.json()).error).toBe("There's no held message with that id.");
  // From the client's address, but Resend couldn't verify it.
  const firstHeld = ago(20);
  await addMessage(p.id, {
    direction: "in",
    status: "unverified",
    singleSender: true,
    subject: "Re: Your wedding inquiry",
    body: "HELD-ONE Is the date still free?",
    sentAt: firstHeld,
  });

  await page.goto(p.page);
  await expect(nextStep(page)).toContainText("Check E2E's held reply");
  await expect(nextStep(page)).toContainText(
    `It came from E2E's address ${dayAgo(studioDayOf(firstHeld), studioToday())}, but it couldn't be verified. Check on the thread that it's theirs.`,
  );
  await expect(nextStep(page).getByRole("link", { name: "Open the thread" })).toHaveAttribute(
    "href",
    `${p.page}?tab=messages`,
  );
  // Checked another way: Mark handled settles it, here and on Today.
  await expect(async () => {
    if (await nextStep(page).getByText("Check E2E's held reply").isVisible()) {
      await nextStep(page).getByRole("button", { name: "Mark handled" }).click({ timeout: 2_000 });
    }
    await expect(nextStep(page)).not.toContainText("held reply", { timeout: 2_000 });
  }).toPass();
  const dismissed = (await readProject(p.id, "today_dismissed")).today_dismissed as Record<string, string>;
  expect(Object.entries(dismissed).filter(([k]) => k.startsWith("held:")).map(([, v]) => v)).toEqual(["handled"]);

  // A newer held email is a new step.
  await addMessage(p.id, {
    direction: "in",
    status: "unverified",
    singleSender: true,
    subject: "Re: Your wedding inquiry",
    body: "HELD-TWO Also, can we bring the dog?",
    sentAt: ago(10),
  });
  await page.goto(`${p.page}?tab=messages`);
  await expect(nextStep(page)).toContainText("Check E2E's held reply");
  // A reply isn't drafted from it until it's checked.
  await openComposeBar(page);
  const panel = page.locator("#compose");
  const heldLine = "E2E's newest reply is held. Check it on the thread and confirm it, or add a steer.";
  await expect(async () => {
    await panel.getByRole("button", { name: "Draft with AI" }).click();
    await expect(panel.getByText(heldLine)).toBeVisible({ timeout: 2_000 });
  }).toPass();

  // Confirmed as theirs: it joins the conversation, and the step is answering it.
  const row = page.getByRole("list", { name: "Messages" }).getByRole("listitem").filter({ hasText: "HELD-TWO" });
  const confirmed = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/admin/messages" && r.request().method() === "POST",
  );
  await row.getByRole("button", { name: "It's from E2E" }).click();
  const res = await confirmed;
  expect(res.status(), await res.text()).toBe(200);
  // The thread's status line says so and takes the focus; the row keeps the detail.
  await expect(threadStatus(page)).toHaveText("Confirmed.");
  await expect(threadStatus(page)).toBeFocused();
  await expect(row).toContainText("Confirmed by you.");
  await expect(nextStep(page)).toContainText("Answer E2E");
  const { data } = await testStore()!
    .from("client_messages")
    .select("status, status_detail")
    .eq("project_id", p.id)
    .like("body_text", "HELD-TWO%");
  expect(data).toEqual([{ status: "received", status_detail: "Confirmed by you." }]);
});

// ── Compose's Cc, and who gets the emails ──

// A text as a regular expression matches it, character for character.
const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// What Compose's Cc field and the people card's fields say under them.
const COMPOSE_CC_HELP =
  "Starts from the project's Cc list. A change here is for this email only, unless you keep the address on the project.";
const CARD_CC_HELP =
  "Copied on your emails from the site and on the answers it relays. Their replies are filed here. No portal access.";
const partnerHelp = (first: string) =>
  `Gets your emails from the site and the answers it relays, with ${first}. Can write on the thread, and signs in to the client portal with this address.`;
// The hint every Keep box is described by, shown once.
const KEEP_HINT = /^If you don.t keep it, their replies are held for you to check\.$/;
// A list field's description: its help, then its count against the five.
const listDescription = (help: string, count: number) => new RegExp(`^${esc(help)}\\s+${count} of 5$`);

// The questionnaire as the email body carries it, in the text the server
// stores for it ("words (address)"): to the couple alone, with the project's
// key and the promise that it's filled in; with anyone in Cc, the bare link
// and no promise. The lead stands before the link on its line, and the
// questionnaire line ends with it.
const keyedForm = (id: string) => `\\S+/questionnaire/weddings\\?project=${id}&key=${formKeyFor(id)}`;
const bareForm = (id: string) => `\\S+/questionnaire/weddings\\?project=${id}(?![&\\w-])`;
const keyedLead = (id: string) =>
  new RegExp(`It's already filled in with what I have: the planning questionnaire \\(${keyedForm(id)}\\)`);
const bareLead = (id: string) => new RegExp(`Here it is: the planning questionnaire \\(${bareForm(id)}\\)`);
const keyedNudge = (id: string) =>
  new RegExp(
    `there's one thing that helps me prepare, and it's already filled in with what I have: the planning questionnaire \\(${keyedForm(id)}\\)`,
  );
const bareNudge = (id: string) =>
  new RegExp(`there's one thing that helps me prepare: the planning questionnaire \\(${bareForm(id)}\\)`);
const KEYED_TEXT = /key=|already filled in/;
// Every questionnaire link's address, keyed or bare.
const keyedHref = (id: string) => new RegExp(`/questionnaire/weddings\\?project=${id}&key=${formKeyFor(id)}$`);
const bareHref = (id: string) => new RegExp(`/questionnaire/weddings\\?project=${id}$`);

// The Compose panel's parts, by role and name, and its open step: on a plain
// ?tab=messages the bar starts closed, and "Write email" opens it (a
// hand-off, a #compose address or a kept email opens it by itself, and it's
// left open).
function composer(page: Page) {
  const panel = page.locator("#compose");
  return {
    panel,
    open: () => openComposeBar(page),
    cc: panel.getByRole("textbox", { name: "Cc", exact: true }),
    subject: panel.getByRole("textbox", { name: "Subject", exact: true }),
    body: panel.getByRole("textbox", { name: "Email body", exact: true }),
    template: panel.getByRole("combobox", { name: "Email template" }),
    send: panel.getByRole("button", { name: "Send to client" }),
    // A chip, by its remove button.
    chip: (address: string) => panel.getByRole("button", { name: `Remove ${address}` }),
    keep: (address: string) => panel.getByRole("checkbox", { name: `Keep ${address} on this project` }),
  };
}
type Composer = ReturnType<typeof composer>;

// Adds a Cc chip, again until the panel has woken up and takes it.
async function addChip(c: Composer, address: string) {
  await expect(async () => {
    if (!(await c.chip(address).count())) {
      await c.cc.fill(address);
      await c.panel.getByRole("button", { name: "Add", exact: true }).click({ timeout: 2_000 });
    }
    await expect(c.chip(address)).toBeVisible({ timeout: 2_000 });
  }).toPass();
}

// Removes a Cc chip, again until the panel has woken up and takes it.
async function removeChip(c: Composer, address: string) {
  await expect(async () => {
    if (await c.chip(address).count()) await c.chip(address).click({ timeout: 2_000 });
    await expect(c.chip(address)).toHaveCount(0, { timeout: 2_000 });
  }).toPass();
}

// Picks a template, again until the panel has woken up and fills it.
async function pickTemplate(c: Composer, id: string, fills: RegExp) {
  await editor(c.panel, "Email body");
  await expect(async () => {
    await c.template.selectOption("");
    await c.template.selectOption(id);
    await expect.poll(() => richText(c.body), { timeout: 1_000 }).toMatch(fills);
  }).toPass();
}

// A plain email with no template, on a project whose thread has no subject.
async function writePlain(c: Composer, subject: string) {
  await c.subject.fill(subject);
  await writeRich(await editor(c.panel, "Email body"), "Hi,\n\nA quick note about the day.\n\nJulian");
}

// The questionnaire as the body has it, polled: its text matches `text`, and
// every questionnaire link in it (one at least) goes to `href`.
async function expectQuestionnaire(c: Composer, text: RegExp, href: RegExp) {
  await expect.poll(() => richText(c.body)).toMatch(text);
  const links = (await richLinks(c.body)).filter((l) => l.href.includes("/questionnaire/"));
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) expect(link.href).toMatch(href);
}
const expectKeyedLead = (c: Composer, id: string) => expectQuestionnaire(c, keyedLead(id), keyedHref(id));
async function expectBareLead(c: Composer, id: string) {
  await expectQuestionnaire(c, bareLead(id), bareHref(id));
  expect(await richText(c.body)).not.toMatch(KEYED_TEXT);
}

const axeViolations = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).disableRules(["color-contrast"]).analyze()).violations;

test("compose: a surprise proposal's own outfit tip leaves the session prep email while anyone is in Cc", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "surprise tips", { serviceType: "engagements-couples" });
  await patchProject(p.id, { package: "Surprise Proposal" });
  const anyCouple = outfitLine("engagements-couples")!;
  const c = composer(page);
  await page.goto(`${p.page}?compose=session-prep#compose`);
  await editor(c.panel, "Email body");
  await expect.poll(() => richText(c.body)).toContain(SURPRISE_TIP);
  const friend = stampedAddress("friend");
  await addChip(c, friend);
  await expect.poll(() => richText(c.body)).toContain(anyCouple);
  expect(await richText(c.body)).not.toContain(SURPRISE_TIP);
  await removeChip(c, friend);
  await expect.poll(() => richText(c.body)).toContain(SURPRISE_TIP);
});

test("compose: To names the couple, Cc starts from the project's list, and each address added here gets its own Keep box, described by the hint", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const saved = stampedAddress("planner");
  const p = await newProject(adminRequest, "cc chips", {
    partner: { email: stampedAddress("partner"), name: "Sam Lane" },
    cc: [saved],
  });
  const c = composer(page);
  await page.goto(`${p.page}?tab=messages`);
  await c.open();

  await expect(c.panel.getByText("To: E2E, Sam", { exact: true })).toBeVisible();
  await expect(c.cc).toHaveAccessibleDescription(listDescription(COMPOSE_CC_HELP, 1));
  // An address already on the project's list has nothing to keep.
  await expect(c.chip(saved)).toBeVisible();
  await expect(c.keep(saved)).toHaveCount(0);
  await expect(c.panel.getByText("Everyone in Cc gets this email and its links.", { exact: true })).toBeVisible();
  await expect(
    c.panel.getByText(/^With a Cc, the questionnaire link opens without E2E.s details\. They get the filled-in form in their portal\.$/),
  ).toBeVisible();

  // Added here, by the button or by Enter: the cleared input keeps the focus.
  const mother = stampedAddress("mother");
  const venue = stampedAddress("venue");
  await addChip(c, mother);
  await expect(c.cc).toBeFocused();
  await expect(c.cc).toHaveValue("");
  await c.cc.fill(venue);
  await c.cc.press("Enter");
  await expect(c.chip(venue)).toBeVisible();
  await expect(c.cc).toBeFocused();
  await expect(c.cc).toHaveValue("");
  await expect(c.cc).toHaveAccessibleDescription(listDescription(COMPOSE_CC_HELP, 3));
  // Each its own box, off until ticked, each described by the one hint.
  for (const address of [mother, venue]) {
    await expect(c.keep(address)).not.toBeChecked();
    await expect(c.keep(address)).toHaveAccessibleDescription(KEEP_HINT);
  }
  await expect(c.panel.getByText(KEEP_HINT)).toHaveCount(1);

  // With the editor mounted: the body is a named textbox.
  await editor(c.panel, "Email body");
  expect(await axeViolations(page)).toEqual([]);

  // Five is the most: a sixth isn't added, the input and Add stay usable, and
  // the field says why.
  for (const address of [stampedAddress("officiant"), stampedAddress("florist")]) await addChip(c, address);
  await expect(c.cc).toHaveAccessibleDescription(listDescription(COMPOSE_CC_HELP, 5));
  const sixth = stampedAddress("caterer");
  await c.cc.fill(sixth);
  await c.panel.getByRole("button", { name: "Add", exact: true }).click();
  await expect(c.chip(sixth)).toHaveCount(0);
  await expect(c.cc).toHaveValue(sixth);
  await expect(c.cc).toHaveAccessibleDescription(/^The Cc list holds up to 5 addresses\.\s+5 of 5$/);
});

test("compose: a chip removed from the keyboard hands the focus to the next chip, and the last one back to the input", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "chip focus");
  const c = composer(page);
  const first = stampedAddress("planner");
  const second = stampedAddress("mother");
  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  await addChip(c, first);
  await addChip(c, second);

  await c.chip(first).press("Enter");
  await expect(c.chip(first)).toHaveCount(0);
  await expect(c.chip(second)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(c.chip(second)).toHaveCount(0);
  await expect(c.cc).toBeFocused();
  // With nobody in Cc, the lines about it go.
  await expect(c.panel.getByText("Everyone in Cc gets this email and its links.", { exact: true })).toHaveCount(0);
  await expect(c.cc).toHaveAccessibleDescription(listDescription(COMPOSE_CC_HELP, 0));
});

test("compose: a saved Cc taken off for one email goes without a Cc, and the project's list stays", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const saved = stampedAddress("planner");
  const p = await newProject(adminRequest, "cc once", { cc: [saved] });
  const c = composer(page);
  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  await removeChip(c, saved);
  await writePlain(c, "Just the two of us");
  await c.send.click();
  await expect(page.getByRole("status").filter({ hasText: "Sent to the client. To E2E." })).toBeVisible(SEND_WAIT);

  // The payload as a send with no Cc always was: To a string, no cc at all.
  const sends = sentTo(await fakes.calls("resend"), p.email);
  expect(sends).toHaveLength(1);
  expect(sends[0].body?.to).toBe(p.email);
  expect(sends[0].body).not.toHaveProperty("cc");
  expect((await readProject(p.id, "cc_emails")).cc_emails).toEqual([saved]);
  // The next email starts from the project's list again.
  await expect(c.chip(saved)).toBeVisible();
});

test("compose: Keep asks first, copies the address, saves it once the email has gone and tells the client once", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const planner = stampedAddress("planner");
  const p = await newProject(adminRequest, "keep cc");
  const c = composer(page);
  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  await addChip(c, planner);
  await c.keep(planner).check();
  await writePlain(c, "Meet your planner");

  // Saying no to the question sends nothing.
  const asked: string[] = [];
  page.once("dialog", (d) => {
    asked.push(d.message());
    void d.dismiss();
  });
  await c.send.click();
  await expect
    .poll(() => asked)
    .toEqual([`${planner} will be copied on your emails from the site, and E2E gets an email naming them.`]);
  expect(sentTo(await fakes.calls("resend"), p.email)).toEqual([]);
  expect((await readProject(p.id, "cc_emails")).cc_emails).toEqual([]);

  page.once("dialog", (d) => void d.accept());
  await c.send.click();
  await expect(
    page.getByRole("status").filter({
      hasText: `Sent to the client. To E2E, Cc ${planner}. Kept ${planner} on the project. E2E was emailed about it.`,
    }),
  ).toBeVisible(SEND_WAIT);

  // The email, Cc the planner; then one note to the client alone, under a key
  // of its own made from the email's.
  const sends = sentTo(await fakes.calls("resend"), p.email);
  expect(sends).toHaveLength(2);
  const email = sends.find((s) => ccOf(s).includes(planner));
  const notices = sends.filter((s) => String(s.body?.subject).startsWith(`I'm copying ${planner} on emails about `));
  expect(email, "the email went with the planner in Cc").toBeTruthy();
  expect(notices).toHaveLength(1);
  expect(toOf(notices[0])).toEqual([p.email]);
  expect(ccOf(notices[0])).toEqual([]);
  expect(bccOf(notices[0])).toEqual([]);
  expect(notices[0].headers["idempotency-key"]).toBe(
    `people-${email?.headers["idempotency-key"]}-${mailHash(planner) ?? planner}`,
  );

  const kept = (await readProject(p.id, "cc_emails, status_history")) as {
    cc_emails: string[];
    status_history: { note?: string }[];
  };
  expect(kept.cc_emails).toEqual([planner]);
  expect(kept.status_history.map((h) => h.note)).toContain(`Cc added: ${planner}.`);
  // Saved now: the next email's chip comes from the project, with nothing to keep.
  await expect(c.chip(planner)).toBeVisible();
  await expect(c.keep(planner)).toHaveCount(0);
});

test("compose: Keep on two addresses asks once, naming both, and says the client gets a separate email about each", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const planner = stampedAddress("planner");
  const mother = stampedAddress("mother");
  const p = await newProject(adminRequest, "keep two");
  const c = composer(page);
  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  for (const address of [planner, mother]) {
    await addChip(c, address);
    await c.keep(address).check();
  }
  await writePlain(c, "Your planner and family, copied");

  // Saying no sends nothing and keeps nothing.
  const asked: string[] = [];
  page.once("dialog", (d) => {
    asked.push(d.message());
    void d.dismiss();
  });
  await c.send.click();
  await expect
    .poll(() => asked)
    .toEqual([
      `${planner} and ${mother} will be copied on your emails from the site, and E2E gets a separate email about each of them.`,
    ]);
  expect(sentTo(await fakes.calls("resend"), p.email)).toEqual([]);
  expect((await readProject(p.id, "cc_emails")).cc_emails).toEqual([]);
});

test("compose: a kept address is saved even when the client's note about it is refused, and the panel says to tell them", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  // The client's address is one the fake Resend refuses.
  const client = stampedAddress("client", "fail.test");
  const planner = stampedAddress("planner");
  const p = await newProject(adminRequest, "keep refused", { email: client });
  const c = composer(page);
  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  await addChip(c, planner);
  await c.keep(planner).check();
  await writePlain(c, "A planner on the thread");

  // This email went once already under its key (that answer never came
  // back), so the send is a repeat and nothing new goes to the fake Resend.
  // Only the client's note about the kept address does, and it's refused.
  await page.route("**/api/admin/send-email", async (route) => {
    const posted = route.request().postDataJSON() as { idempotencyKey: string; subject?: string; bodyHtml: string };
    // Kept as the send keeps it: the HTML, with the text derived from it.
    await addMessage(p.id, {
      direction: "out",
      subject: posted.subject,
      bodyHtml: posted.bodyHtml,
      toAddr: client,
      ccAddr: planner,
      idempotencyKey: posted.idempotencyKey,
    });
    await route.continue();
  });
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/admin/send-email");
  page.once("dialog", (d) => void d.accept());
  await c.send.click();
  const answer = await answered;
  expect(answer.status()).toBe(200);
  expect((await answer.json()).kept).toEqual([
    { email: planner, saved: true, notice: "failed", reason: "Resend refused it (The recipient was rejected.)" },
  ]);

  await expect(page.getByRole("status").filter({ hasText: `Sent to the client. To E2E, Cc ${planner}.` })).toBeVisible(SEND_WAIT);
  await expect(
    page.getByRole("alert").filter({
      hasText: `Kept ${planner}. The email to E2E didn't go (Resend refused it (The recipient was rejected.)). Tell them yourself.`,
    }),
  ).toBeVisible();
  const kept = (await readProject(p.id, "cc_emails, status_history")) as {
    cc_emails: string[];
    status_history: { note?: string }[];
  };
  expect(kept.cc_emails).toEqual([planner]);
  expect(kept.status_history.map((h) => h.note)).toContain(`Cc added: ${planner}. E2E wasn't emailed about it.`);
  // The refused note stays on the thread as a failed project update.
  const updates = (await readMessages(p.id, "kind, status, to_addr")).filter((r) => r.kind === "update");
  expect(updates).toEqual([{ kind: "update", status: "failed", to_addr: client }]);
  expect(sentTo(await fakes.calls("resend"), client).map((s) => s.status)).toEqual([422]);
});

test("compose: a kept address the Cc list filled up against after the page was drawn still goes on the email, isn't saved, and the panel says why", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const four = ["planner", "mother", "venue", "officiant"].map((tag) => stampedAddress(tag));
  const fifth = stampedAddress("florist");
  const added = stampedAddress("caterer");
  const p = await newProject(adminRequest, "keep full", { cc: four });
  const c = composer(page);
  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  // The panel is drawn with four saved, so a fifth chip fits and has a Keep box.
  for (const address of four) await expect(c.chip(address)).toBeVisible();

  // A fifth saved since, elsewhere: the list is full by the time the send lands.
  await seedPeople(p.id, { cc: [...four, fifth] });
  await addChip(c, added);
  await c.keep(added).check();
  await writePlain(c, "Your vendors, all copied");

  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/admin/send-email");
  page.once("dialog", (d) => void d.accept());
  await c.send.click();
  const answer = await answered;
  expect(answer.status()).toBe(200);
  expect((await answer.json()).kept).toEqual([
    { email: added, saved: false, notice: "none", reason: "The Cc list holds up to 5 addresses." },
  ]);

  // The email went, Cc the chips as they stood; the panel says the address
  // wasn't kept, and the sent line claims nothing was.
  const sentLine = page.getByRole("status").filter({ hasText: "Sent to the client." });
  await expect(sentLine).toContainText(`Sent to the client. To E2E, Cc ${[...four, added].join(", ")}.`, SEND_WAIT);
  await expect(sentLine).not.toContainText("Kept");
  await expect(c.panel.getByRole("alert")).toHaveText([`${added} wasn't kept: The Cc list holds up to 5 addresses.`]);

  // One email and no note to the client about the address.
  const sends = sentTo(await fakes.calls("resend"), p.email);
  expect(sends).toHaveLength(1);
  expect(ccOf(sends[0])).toEqual([...four, added]);
  expect(sends.filter((s) => String(s.body?.subject).startsWith(`I'm copying ${added} on emails about `))).toEqual([]);

  // The saved list is the five it held, without the address.
  const after = (await readProject(p.id, "cc_emails, status_history")) as {
    cc_emails: string[];
    status_history: { note?: string }[];
  };
  expect(after.cc_emails).toEqual([...four, fifth]);
  expect(after.status_history.map((h) => h.note)).not.toContain(`Cc added: ${added}.`);
  // The next email starts from the saved five.
  await expect(c.chip(fifth)).toBeVisible();
  await expect(c.chip(added)).toHaveCount(0);
});

test("compose: a second photographer can be copied but never kept", async ({ adminRequest, adminPage: page, fakes }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const second = stampedAddress("second");
  const p = await newProject(adminRequest, "photographer cc");
  const added = await adminRequest.post("/api/admin/collaborators", {
    data: { action: "add", projectId: p.id, email: second, name: "Riley Shooter", sendInvite: false },
  });
  expect(added.status(), await added.text()).toBe(200);

  const c = composer(page);
  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  await addChip(c, second);
  await expect(
    c.panel.getByText("A second photographer on this project. Their replies come to you only.", { exact: true }),
  ).toBeVisible();
  await expect(c.keep(second)).toHaveCount(0);
  await expect(c.panel.getByRole("checkbox", { name: /^Keep / })).toHaveCount(0);
  await expect(c.panel.getByText(KEEP_HINT)).toHaveCount(0);

  await writePlain(c, "Your second shooter");
  await c.send.click();
  await expect(page.getByRole("status").filter({ hasText: `Sent to the client. To E2E, Cc ${second}.` })).toBeVisible(SEND_WAIT);
  const sends = sentTo(await fakes.calls("resend"), p.email);
  expect(sends).toHaveLength(1);
  expect(ccOf(sends[0])).toEqual([second]);
  expect((await readProject(p.id, "cc_emails")).cc_emails).toEqual([]);
});

test("compose: a template with link tokens fills as named links, the map's words and the token's address, a link alone on its line starting with a capital, and goes out so", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "named links");
  const call = siteSettingsFallback.calls.weddingTimelineCall.url;
  const c = composer(page);
  await page.goto(`${p.page}?compose=planning-kickoff`);
  await editor(c.panel, "Email body");
  await expect.poll(() => richLinks(c.body)).toEqual([
    // After the lead on its line: no capital.
    { words: "the planning questionnaire", href: expect.stringMatching(keyedHref(p.id)) },
    // Alone on their lines: a capital.
    { words: "The timeline call", href: call },
    { words: "Your client portal", href: expect.stringMatching(new RegExp(`/portal/projects/${p.id}$`)) },
  ]);
  const text = await richText(c.body);
  expect(text).toMatch(keyedLead(p.id));
  expect(text).toContain(`plan the day together here:\nThe timeline call: ${call}\n`);
  expect(text).toMatch(new RegExp(`And for everything else:\\nYour client portal: \\S+/portal/projects/${p.id}\\n`));

  await c.send.click();
  await expect(page.getByRole("status").filter({ hasText: "Sent to the client." })).toBeVisible(SEND_WAIT);
  const [sent] = sentTo(await fakes.calls("resend"), p.email);
  expect(htmlOf(sent)).toMatch(new RegExp(`<a href="${esc(call)}"[^>]*>The timeline call</a>`));
  expect(String(sent?.body?.text)).toContain(`\nThe timeline call: ${call}\n`);
});

test("compose: with anyone in Cc the questionnaire templates and the questionnaire line go without the key or the filled-in promise, in the href, the text and the row", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const saved = stampedAddress("planner");
  const p = await newProject(adminRequest, "unkeyed", { cc: [saved] });
  const c = composer(page);

  await page.goto(`${p.page}?compose=planning-kickoff`);
  await editor(c.panel, "Email body");
  await expectBareLead(c, p.id);
  await pickTemplate(c, "questionnaire-reminder", /finishing the form helps me arrive prepared/);
  await expectBareLead(c, p.id);
  // A pre-shoot email's questionnaire line, too.
  await pickTemplate(c, "discovery-invite", /A quick 15-20 minute call/);
  await expectQuestionnaire(c, bareNudge(p.id), bareHref(p.id));
  expect(await richText(c.body)).not.toMatch(KEYED_TEXT);

  await c.send.click();
  await expect(page.getByRole("status").filter({ hasText: `Sent to the client. To E2E, Cc ${saved}.` })).toBeVisible(SEND_WAIT);
  // One email: the client's copy is the planner's, with no key anywhere in
  // it, and the row keeps what went.
  const sends = sentTo(await fakes.calls("resend"), p.email);
  expect(sends).toHaveLength(1);
  expect(ccOf(sends[0])).toEqual([saved]);
  const text = String(sends[0].body?.text);
  const html = htmlOf(sends[0]);
  expect(text).toMatch(bareNudge(p.id));
  expect(html).toMatch(
    new RegExp(`<a href="[^"]+/questionnaire/weddings\\?project=${p.id}"[^>]*>the planning questionnaire</a>`),
  );
  const [row] = (await readMessages(p.id, "direction, body_text, body_html")).filter((r) => r.direction === "out");
  expect(row.body_text).toBe(text);
  for (const part of [text, html, String(row.body_html)]) {
    expect(part).toContain(`/questionnaire/weddings?project=${p.id}`);
    expect(part).not.toMatch(KEYED_TEXT);
  }
});

test("compose: a Cc chip added, then removed: the questionnaire line and the lead with its link swap whole both ways, the link losing and regaining its key", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const planner = stampedAddress("planner");
  const p = await newProject(adminRequest, "lead follows");
  const c = composer(page);
  // To the couple alone, both questionnaire templates read as they always
  // did: the key and the filled-in promise.
  await page.goto(`${p.page}?compose=questionnaire-reminder`);
  await editor(c.panel, "Email body");
  await expectKeyedLead(c, p.id);

  // The questionnaire line, whole, both ways.
  await pickTemplate(c, "discovery-invite", /A quick 15-20 minute call/);
  await expectQuestionnaire(c, keyedNudge(p.id), keyedHref(p.id));
  await addChip(c, planner);
  await expectQuestionnaire(c, bareNudge(p.id), bareHref(p.id));
  expect(await richText(c.body)).not.toMatch(KEYED_TEXT);
  await removeChip(c, planner);
  await expectQuestionnaire(c, keyedNudge(p.id), keyedHref(p.id));

  // The lead with its link, both ways.
  await pickTemplate(c, "planning-kickoff", /time to plan/);
  await expectKeyedLead(c, p.id);
  await addChip(c, planner);
  await expectBareLead(c, p.id);
  await removeChip(c, planner);
  await expectKeyedLead(c, p.id);
  await addChip(c, planner);
  await expectBareLead(c, p.id);

  await c.send.click();
  await expect(page.getByRole("status").filter({ hasText: `Sent to the client. To E2E, Cc ${planner}.` })).toBeVisible(SEND_WAIT);
  const sends = sentTo(await fakes.calls("resend"), p.email);
  expect(sends).toHaveLength(1);
  expect(ccOf(sends[0])).toEqual([planner]);
  expect(String(sends[0].body?.text)).toMatch(bareLead(p.id));
  expect(String(sends[0].body?.text)).not.toMatch(KEYED_TEXT);
  // Copied once, not kept.
  expect((await readProject(p.id, "cc_emails")).cc_emails).toEqual([]);
});

test("compose: with a Cc an edited questionnaire line ends '…helps me prepare: the planning questionnaire' with its key gone, and taking the Cc off gives back the key, never the words", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const planner = stampedAddress("planner");
  const p = await newProject(adminRequest, "edited line");
  const c = composer(page);
  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  await pickTemplate(c, "discovery-invite", /A quick 15-20 minute call/);
  await expectQuestionnaire(c, keyedNudge(p.id), keyedHref(p.id));
  // A word of Julian's in the line, so it no longer swaps whole.
  await replaceInRich(c.body, "there's one thing", "there's one small thing");
  const edited = (form: string) =>
    new RegExp(
      `When you have a few minutes, there's one small thing that helps me prepare: the planning questionnaire \\(${form}\\)`,
    );

  // With a Cc, the promise goes with its comma, the line ends where the
  // unkeyed one does, and the link loses its key.
  await addChip(c, planner);
  await expectQuestionnaire(c, edited(bareForm(p.id)), bareHref(p.id));
  const text = await richText(c.body);
  expect(text).not.toMatch(KEYED_TEXT);
  expect(text).not.toMatch(/, :|and it's :|prepare, the planning/);
  // Taken off: the link has its key again, and the promise stays gone.
  await removeChip(c, planner);
  await expectQuestionnaire(c, edited(keyedForm(p.id)), keyedHref(p.id));
  expect(await richText(c.body)).not.toContain("already filled in");
});

test("compose: a sentence of Julian's that opens like the unkeyed lead stays as written while the questionnaire lead and link follow the Cc chips", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const planner = stampedAddress("planner");
  const p = await newProject(adminRequest, "own lead");
  const c = composer(page);
  const tabs = page.getByRole("navigation", { name: "Project" });
  // The unkeyed lead's words before another link, at the end of the body.
  const own = `Here it is: https://example.com/files/${p.id}/timeline.pdf`;
  const ownLast = new RegExp(`${esc(`\n\n${own}`)}$`);
  const ownText = () => richText(c.body);

  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  await pickTemplate(c, "planning-kickoff", /time to plan/);
  await appendRich(c.body, `\n\n${own}`);
  await expect.poll(ownText).toMatch(ownLast);
  await expectKeyedLead(c, p.id);

  // Drawn again from the kept email, with nobody in Cc.
  await tabs.getByRole("link", { name: "Overview" }).click();
  await expect(page.getByText("No inquiry message on this project.")).toBeVisible();
  await tabs.getByRole("link", { name: "Messages" }).click();
  await editor(c.panel, "Email body");
  await expect.poll(ownText).toMatch(ownLast);
  await expectKeyedLead(c, p.id);

  // A chip added and taken off: the template's lead and link switch both
  // ways, and the sentence stays as it was written.
  await addChip(c, planner);
  await expectBareLead(c, p.id);
  expect(await ownText()).toMatch(ownLast);
  await removeChip(c, planner);
  await expectKeyedLead(c, p.id);
  expect(await ownText()).toMatch(ownLast);
  expect(await ownText()).not.toMatch(/already filled in with what I have: https:\/\/example\.com/);

  await c.send.click();
  await expect(page.getByRole("status").filter({ hasText: "Sent to the client. To E2E." })).toBeVisible(SEND_WAIT);
  const sends = sentTo(await fakes.calls("resend"), p.email);
  expect(sends).toHaveLength(1);
  expect(String(sends[0].body?.text)).toContain(own);
  expect(String(sends[0].body?.text)).toMatch(keyedLead(p.id));
});

test("compose: the keyed lead on a line of its own above its link becomes 'Here it is:' with a Cc, the href bare", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const planner = stampedAddress("planner");
  const p = await newProject(adminRequest, "lead apart");
  const c = composer(page);
  const keyedWords = "It's already filled in with what I have:";

  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  await pickTemplate(c, "planning-kickoff", /time to plan/);
  // The link moved to a line of its own under the lead.
  await replaceInRich(c.body, "what I have: ", "what I have:");
  await page.keyboard.press("Shift+Enter");
  await expectQuestionnaire(
    c,
    new RegExp(`${esc(keyedWords)}\\nthe planning questionnaire: ${keyedForm(p.id)}\\n`),
    keyedHref(p.id),
  );

  await addChip(c, planner);
  await expectQuestionnaire(c, new RegExp(`\\nHere it is:\\nthe planning questionnaire: ${bareForm(p.id)}\\n`), bareHref(p.id));
  expect(await richText(c.body)).not.toMatch(KEYED_TEXT);

  await c.send.click();
  await expect(page.getByRole("status").filter({ hasText: `Sent to the client. To E2E, Cc ${planner}.` })).toBeVisible(SEND_WAIT);
  const sends = sentTo(await fakes.calls("resend"), p.email);
  expect(sends).toHaveLength(1);
  expect(String(sends[0].body?.text)).not.toMatch(KEYED_TEXT);
  expect(htmlOf(sends[0])).not.toMatch(KEYED_TEXT);
});

test("compose: a kept email follows the project's Cc list as it changes, and goes without the key while anyone is in Cc", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const saved = stampedAddress("planner");
  const p = await newProject(adminRequest, "kept draft cc");
  const c = composer(page);
  const tabs = page.getByRole("navigation", { name: "Project" });
  // Away to Overview and back, with the project's list changed meanwhile;
  // the email being written comes back each time.
  const reopen = async (change: () => Promise<unknown>) => {
    await tabs.getByRole("link", { name: "Overview" }).click();
    await expect(page.getByText("No inquiry message on this project.")).toBeVisible();
    await change();
    await tabs.getByRole("link", { name: "Messages" }).click();
    await editor(c.panel, "Email body");
    await expect.poll(() => richText(c.body)).toContain("KEPT-DRAFT");
  };

  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  await pickTemplate(c, "planning-kickoff", /time to plan/);
  await appendRich(c.body, "\n\nKEPT-DRAFT");
  await expect.poll(() => richText(c.body)).toContain("KEPT-DRAFT");
  await expectKeyedLead(c, p.id);

  // Saved on the project since: the chip follows the list, and the lead and
  // link follow the chip.
  await reopen(() => seedPeople(p.id, { cc: [saved] }));
  await expect(c.chip(saved)).toBeVisible();
  await expectBareLead(c, p.id);
  // Taken off since: the kept email doesn't bring it back.
  await reopen(() => patchProject(p.id, { cc_emails: [] }));
  await expect(c.chip(saved)).toHaveCount(0);
  await expectKeyedLead(c, p.id);
  // Saved again, then sent.
  await reopen(() => seedPeople(p.id, { cc: [saved] }));
  await expect(c.chip(saved)).toBeVisible();
  await expectBareLead(c, p.id);

  await c.send.click();
  await expect(page.getByRole("status").filter({ hasText: `Sent to the client. To E2E, Cc ${saved}.` })).toBeVisible(SEND_WAIT);
  const sends = sentTo(await fakes.calls("resend"), p.email);
  expect(sends).toHaveLength(1);
  expect(ccOf(sends[0])).toEqual([saved]);
  expect(String(sends[0].body?.text)).toContain("KEPT-DRAFT");
  expect(String(sends[0].body?.text)).toMatch(bareLead(p.id));
  expect(String(sends[0].body?.text)).not.toMatch(KEYED_TEXT);
});

test("compose: changing the Cc after a refused send makes it a new email under a new key", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  // An address the fake Resend refuses.
  const refused = stampedAddress("vendor", "fail.test");
  const p = await newProject(adminRequest, "cc retry");
  const c = composer(page);
  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  await addChip(c, refused);
  await writePlain(c, "Load-in times");
  await c.send.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Not sent: Resend refused it (The recipient was rejected.)." }),
  ).toBeVisible();

  await removeChip(c, refused);
  await c.send.click();
  await expect(page.getByRole("status").filter({ hasText: "Sent to the client. To E2E." })).toBeVisible(SEND_WAIT);
  await expect(c.panel.getByText(/may have gone already/)).toHaveCount(0);

  const sends = sentTo(await fakes.calls("resend"), p.email);
  expect(sends.map((s) => s.status)).toEqual([422, 200]);
  expect(ccOf(sends[0])).toEqual([refused]);
  expect(sends[1].body).not.toHaveProperty("cc");
  const [firstKey, secondKey] = sends.map((s) => s.headers["idempotency-key"]);
  expect(firstKey).toBeTruthy();
  expect(secondKey).toBeTruthy();
  expect(secondKey).not.toBe(firstKey);
});

test("compose: ticking Keep after a send whose answer was lost sends it again under the same key, so it goes once", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const planner = stampedAddress("planner");
  const p = await newProject(adminRequest, "keep retry");
  const c = composer(page);
  await page.goto(`${p.page}?tab=messages`);
  await c.open();
  await addChip(c, planner);
  await writePlain(c, "Your planner, copied");

  // The first send goes, but its answer is lost on the way back.
  const keys: string[] = [];
  await page.route("**/api/admin/send-email", async (route) => {
    keys.push((route.request().postDataJSON() as { idempotencyKey: string }).idempotencyKey);
    if (keys.length > 1) {
      await route.continue();
      return;
    }
    await route.fetch();
    await route.fulfill({ status: 502, contentType: "text/plain", body: "Bad gateway" });
  });
  await c.send.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Send it again as it is: the same email never goes twice." }),
  ).toBeVisible();

  // Keep ticked, then sent again: the same email, under the same key.
  await c.keep(planner).check();
  page.once("dialog", (d) => void d.accept());
  await c.send.click();
  await expect(
    page.getByRole("status").filter({
      hasText: `Sent to the client. To E2E, Cc ${planner}. Kept ${planner} on the project. E2E was emailed about it.`,
    }),
  ).toBeVisible(SEND_WAIT);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);

  // One email, Cc the planner, and one note to the client about them.
  const sends = sentTo(await fakes.calls("resend"), p.email);
  expect(sends.filter((s) => ccOf(s).includes(planner))).toHaveLength(1);
  expect(sends.filter((s) => String(s.body?.subject).startsWith(`I'm copying ${planner} on emails about `))).toHaveLength(1);
  expect((await readProject(p.id, "cc_emails")).cc_emails).toEqual([planner]);
});

test("details: the people card sits above second photographer access, its fields and the date are described by their help, and the tab passes axe with chips on it", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const partner = stampedAddress("partner");
  const planner = stampedAddress("planner");
  const p = await newProject(adminRequest, "people card", {
    partner: { email: partner, name: "Sam Lane" },
    cc: [planner],
  });
  // A date the calendar can't read stays as typed, in a text field.
  await patchProject(p.id, { event_date: "Fall 2027" });
  await page.goto(`${p.page}?tab=details`);

  const card = partOf(page, "Who gets the emails");
  await expect(card).toContainText("Sam Lane");
  await expect(card).toContainText(partner);
  for (const name of ["Send sign-in link", "Change", "Remove"]) {
    await expect(card.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect(card.getByText(partnerHelp("E2E"), { exact: true })).toBeVisible();
  await expect(card.getByRole("list", { name: "Cc list" }).getByRole("listitem")).toHaveCount(1);
  await expect(card.getByRole("button", { name: `Remove ${planner}` })).toBeVisible();
  await expect(card.getByRole("textbox", { name: "Cc list", exact: true })).toHaveAccessibleDescription(
    listDescription(CARD_CC_HELP, 1),
  );
  // In the rail, above the second photographers' card.
  const headings = (await page.getByRole("heading", { level: 2 }).allTextContents()).map((h) => h.trim());
  const people = headings.indexOf("Who gets the emails");
  expect(people).toBeGreaterThanOrEqual(0);
  expect(people).toBeLessThan(headings.indexOf("Second photographer access"));

  // Change opens the partner's field, described by the same help.
  const field = card.getByRole("textbox", { name: "Partner", exact: true });
  await expect(async () => {
    if (!(await field.count())) await card.getByRole("button", { name: "Change", exact: true }).click({ timeout: 2_000 });
    await expect(field).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await expect(field).toHaveAccessibleDescription(partnerHelp("E2E"));
  await card.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(field).toHaveCount(0);

  await expect(page.locator("#a-date")).toHaveValue("Fall 2027");
  await expect(page.locator("#a-date")).toHaveAccessibleDescription("Re-enter as YYYY-MM-DD to use the calendar.");

  // With the plan's editor mounted: a textbox named by the form's own label.
  await editor(page, "Plan summary");
  expect(await axeViolations(page)).toEqual([]);
});

test("details: an add-on is picked from the service's list or written, needs a name, comes off again, and reads in the client's view and the recap", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "add-ons");
  await page.goto(`${p.page}?tab=details`);
  const card = partOf(page, "Add-ons");
  const list = card.getByLabel("Add-on", { exact: true });
  const name = card.getByLabel("Name", { exact: true });
  const price = card.getByLabel("Price (optional)", { exact: true });
  const add = card.getByRole("button", { name: "Add", exact: true });
  const rows = card.getByRole("listitem");
  await expect(card.getByText("The client sees these with their price. Bill them on an invoice.")).toBeVisible();
  await expect(rows).toHaveCount(0);
  // With none the card has nothing to print but its title.
  const onPaper = async (shows: boolean) => {
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("heading", { name: "Add-ons", exact: true })).toBeVisible({ visible: shows });
    await page.emulateMedia({ media: "screen" });
  };
  await onPaper(false);

  // The service's own add-ons, by name and price, then one of his own.
  const options = await list.getByRole("option").allTextContents();
  expect(options.at(-1)).toBe("Something else");
  const [listedName, listedPrice] = options[1].split(" · ");
  await expect(async () => {
    await list.selectOption({ index: 1 });
    await expect(name).toHaveValue(listedName, { timeout: 2_000 });
  }).toPass();
  await expect(price).toHaveValue(listedPrice);
  // Both stay his to change.
  await price.fill("$123 as agreed");
  await add.click();
  await expect(card.getByText("Added.")).toBeVisible();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(`${listedName} · $123 as agreed`);
  await onPaper(true);
  await expect(name).toHaveValue("");
  await expect(price).toHaveValue("");

  // "Something else" clears what a listed one filled in.
  await list.selectOption({ index: 1 });
  await expect(name).toHaveValue(listedName);
  await list.selectOption({ label: "Something else" });
  await expect(name).toHaveValue("");
  await expect(price).toHaveValue("");
  await add.click();
  await expect(card.getByText("Name the add-on first.")).toBeVisible();
  await expect(name).toBeFocused();
  await expect(rows).toHaveCount(1);

  // One of his own. Its brackets are words, never a detail left to fill in.
  await name.fill("Guest book [linen]");
  await add.click();
  await expect(rows).toHaveCount(2);
  expect(await axeViolations(page)).toEqual([]);

  // The client's view and the recap, each with its price.
  await page.goto(`${p.page}/client`);
  const seen = page.getByText("Add-ons", { exact: true }).locator("xpath=..").getByRole("listitem");
  await expect(seen).toHaveText([`${listedName}, $123 as agreed`, "Guest book [linen]"]);
  await page.goto(`${p.page}?compose=discovery-recap#compose`);
  const body = await emailBody(page);
  await expect.poll(() => richText(body)).toContain("With these added:");
  await expect.poll(() => richText(body)).toContain(`- ${listedName}, $123 as agreed\n- Guest book (linen)`);

  // Off again from the keyboard, by the button that names it. The focus goes
  // to the next row's, then to the Name box once none is left.
  await page.goto(`${p.page}?tab=details`);
  const remove = (of: string) => card.getByRole("button", { name: `Remove ${of}`, exact: true });
  await expect(async () => {
    if (await remove(`${listedName}, $123 as agreed`).count()) await remove(`${listedName}, $123 as agreed`).press("Enter", { timeout: 2_000 });
    await expect(card.getByText("Removed.")).toBeVisible({ timeout: 5_000 });
  }).toPass();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Guest book [linen]");
  await expect(remove("Guest book [linen]")).toBeFocused();
  await remove("Guest book [linen]").press("Enter");
  await expect(rows).toHaveCount(0);
  await expect(name).toBeFocused();
});

test("details: the add-on list has the prices the project began under, and says so while they aren't today's", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "earlier add-ons");
  const card = partOf(page, "Add-ons");
  const list = card.getByLabel("Add-on", { exact: true });
  const note = card.getByText("The list has this project's 2026 prices, from when it began.");
  const shooter = (price: string) => list.getByRole("option", { name: `Second shooter (Essentials only) · ${price}` });

  await patchProject(p.id, { created_at: "2026-12-22T17:00:00Z" });
  await page.goto(`${p.page}?tab=details`);
  await expect(note).toBeVisible();
  await expect(shooter("$400")).toHaveCount(1);

  await patchProject(p.id, { created_at: "2027-01-02T17:00:00Z" });
  await page.goto(`${p.page}?tab=details`);
  await expect(shooter("$500")).toHaveCount(1);
  await expect(note).toHaveCount(0);
});

// ── The plan summary ──

// Saves the Details tab's fields straight to the update route, as the form
// posts them: the plan as HTML, beside another field.
const savePlan = (request: APIRequestContext, id: string, planSummaryHtml: string) =>
  request.post("/api/admin/update", { data: { id, fields: { planSummaryHtml, budget: "PLAN-BUDGET" } } });

test("details: saved without touching the plan, no plan field is sent and the old text plan stays as it was", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "plan untouched");
  const plan = "PLAN-UNTOUCHED Arrive by two.\n\nThe order of the day is at https://links.example.com/order-of-day for the planner.";
  await seedPlan(p.id, { html: null, text: plan });

  await page.goto(`${p.page}?tab=details`);
  const field = await editor(page, "Plan summary");
  await expect.poll(() => richText(field)).toContain("PLAN-UNTOUCHED Arrive by two.");
  await page.getByLabel("Guest count").fill("140");
  const posted = page.waitForRequest(
    (r) => new URL(r.url()).pathname === "/api/admin/update" && r.method() === "POST",
  );
  await page.getByRole("button", { name: "Save changes" }).click();
  const { fields } = (await posted).postDataJSON() as { fields: Record<string, unknown> };
  expect(fields.guestCount).toBe(140);
  expect(fields).not.toHaveProperty("planSummaryHtml");
  expect(fields).not.toHaveProperty("planSummary");
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  // The old text is as it was, never converted.
  expect(await readProject(p.id, "plan_summary, plan_summary_html, guest_count")).toEqual({
    plan_summary: plan,
    plan_summary_html: null,
    guest_count: 140,
  });
});

test("details: a plan whose text is over 10,000 characters is refused with 422 naming the limit, or the formatting message when only its HTML is over, and nothing is saved", async ({
  adminRequest,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "plan too long");
  await seedPlan(p.id, { html: "<p>PLAN-KEPT Arrive by <strong>two</strong>.</p>" });
  const before = await readProject(p.id, "plan_summary, plan_summary_html, budget");

  let res = await savePlan(adminRequest, p.id, `<p>${"a".repeat(10_001)}</p>`);
  expect(res.status()).toBe(422);
  expect((await res.json()).error).toBe("The plan is too long: keep it under 10,000 characters, links included.");
  // A few thousand characters, each word bold: the cleaned HTML is over its
  // 40,000.
  res = await savePlan(adminRequest, p.id, `<p>${"<strong>a</strong> ".repeat(2_500)}</p>`);
  expect(res.status()).toBe(422);
  expect((await res.json()).error).toBe("The plan has too much formatting to save. Shorten it or take some formatting out.");
  // Nothing from either post: not the plan, not the field beside it.
  expect(await readProject(p.id, "plan_summary, plan_summary_html, budget")).toEqual(before);
});

test("details: a plan posted with a javascript:, data: or relative link is refused with 422 naming its words, and nothing is saved", async ({
  adminRequest,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "plan bad link");
  await seedPlan(p.id, { html: '<p>PLAN-KEPT The timeline is <a href="https://links.example.com/timeline">here</a>.</p>' });
  const before = await readProject(p.id, "plan_summary, plan_summary_html, budget");

  for (const href of ["javascript:alert(1)", "data:text/html,hi", "/files/timeline.pdf"]) {
    const res = await savePlan(adminRequest, p.id, `<p>See <a href="${href}">the timeline</a>.</p>`);
    expect(res.status(), href).toBe(422);
    expect((await res.json()).error, href).toBe(
      "This link can't be saved: the timeline. Use a web address, an email address or a phone number.",
    );
  }
  // The old plan and the other fields are as they were.
  expect(await readProject(p.id, "plan_summary, plan_summary_html, budget")).toEqual(before);
});

// ── A booking's sessions ──
//
// The Overview's checklist on a session of a booking: the booking's contract
// covers a session at Contract signed or later with none of its own, and its
// retainer and, after the shoot, its invoices while it has no invoice of its
// own; the review is asked once for the booking, after its last session. The
// held panel's "Answers for" picks the session Accept puts a held set on.

const checklistItem = (page: Page, label: string) => page.getByRole("listitem").filter({ hasText: label });
const linkDoc = (id: string, type: string, more: Record<string, string> = {}) => ({
  id,
  type,
  label: type,
  url: `https://links.example.com/${id}`,
  uploadedBy: "julian",
  ...more,
});

// Two sessions of one client in a booking named per run: the first with
// Julian's contract at Contract signed (confirmed, so it covers the rest),
// the second at Contract signed with nothing of its own.
async function coveredBooking(request: APIRequestContext, tag: string) {
  const covering = await newProject(request, `${tag} covering`);
  const session = await newProject(request, `${tag} session`, { email: covering.email });
  await patchProject(covering.id, { status: "contract-signed", documents: [linkDoc("c1", "contract")] });
  await patchProject(session.id, { status: "contract-signed" });
  const label = `E2E ${tag} ${Date.now()}`;
  await newBooking(request, [covering, session], label);
  return { covering, session, label };
}

test("overview on a booking's session: the booking's contract covers one with none of its own, and its retainer, then its invoices, while it has no invoice of its own", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const b = await coveredBooking(adminRequest, "Covered");
  const item = (label: string) => checklistItem(page, label);
  const covered = `Covered by ${b.label}`;

  await page.goto(b.session.page);
  await expect(page.getByRole("heading", { name: "Toward the shoot" })).toBeVisible();
  await expect(item("Contract added")).toContainText(`Contract added: done. ${covered}`);
  await expect(item("Retainer paid")).toContainText(`Retainer paid: done. ${covered}`);

  // An unpaid invoice of its own: the retainer reads it, as on a one-off,
  // while the contract stays the booking's.
  await patchProject(b.session.id, { documents: [linkDoc("i1", "invoice", { dueAt: "2027-01-01" })] });
  await page.reload();
  await expect(item("Contract added")).toContainText(`Contract added: done. ${covered}`);
  await expect(item("Retainer paid")).toContainText("Retainer paid: not yet");
  await expect(item("Retainer paid")).not.toContainText("Covered by");

  // After the shoot, with no invoice of its own: the invoices are covered
  // too, never "No invoice yet".
  await patchProject(b.session.id, { status: "delivered", documents: [] });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Toward delivery" })).toBeVisible();
  await expect(item("Invoices paid")).toContainText(`Invoices paid: done. ${covered}`);
  await expect(item("Invoices paid")).not.toContainText("No invoice yet");
});

test("overview on a booking's session: not covered while the only covering session is archived or declined, or isn't confirmed, and a one-off reads as today", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const b = await coveredBooking(adminRequest, "Uncovered");
  const item = (label: string) => checklistItem(page, label);
  const expectOwn = async (url: string) => {
    await page.goto(url);
    await expect(page.getByRole("heading", { name: "Toward the shoot" })).toBeVisible();
    await expect(item("Contract added")).toContainText("Contract added: not yet");
    await expect(item("Retainer paid")).toContainText("Retainer paid: not yet. No invoice yet");
    await expect(page.getByText(/Covered by/)).toHaveCount(0);
  };

  // A covering session that isn't live covers nothing, whatever it held.
  for (const status of ["archived", "declined"]) {
    await patchProject(b.covering.id, { status });
    await expectOwn(b.session.page);
  }
  // Back at Booked with its contract and no welcome: not confirmed, so the
  // booking isn't covered.
  await patchProject(b.covering.id, { status: "booked" });
  await expectOwn(b.session.page);

  // A one-off at Contract signed with no contract of its own.
  const single = await newProject(adminRequest, "Uncovered one-off");
  await patchProject(single.id, { status: "contract-signed" });
  await expectOwn(single.page);
});

test("overview on a booking's session: the review row waits on the booking's last session, then reads done on every session once it's asked on any", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const wedding = await newProject(adminRequest, "Review wedding");
  const engagement = await newProject(adminRequest, "Review engagement", {
    email: wedding.email,
    serviceType: "engagements-couples",
    eventDate: "2027-03-06",
  });
  const stamp = Date.now();
  const weddingName = `E2E Review Wedding ${stamp}`;
  await patchProject(wedding.id, { status: "planning", project_name: weddingName });
  await patchProject(engagement.id, { status: "delivered" });
  await newBooking(adminRequest, [engagement, wedding], `E2E Review ${stamp}`);
  const item = () => checklistItem(page, "Review asked for");

  await page.goto(engagement.page);
  await expect(page.getByRole("heading", { name: "Toward delivery" })).toBeVisible();
  await expect(item()).toContainText(`Review asked for: not yet. After ${weddingName}`);

  // Noted as sent on the wedding since the booking was made: done here too,
  // with no "After".
  const history = (await readProject(wedding.id, "status_history")).status_history as Record<string, unknown>[];
  await patchProject(wedding.id, {
    status_history: [...history, { kind: "note", note: "Review request noted as sent", changedAt: new Date().toISOString() }],
  });
  await page.reload();
  await expect(item()).toContainText("Review asked for: done");
  await expect(item()).not.toContainText("After");
});

test("held answers on a booking's session: 'Answers for' lists the holder first, then the booking's open sessions of the set's service, and Accept puts the set on the one picked", async ({
  adminRequest,
  adminPage: page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const holder = await newProject(adminRequest, "Held holder");
  const target = await newProject(adminRequest, "Held target", { email: holder.email });
  const stamp = Date.now();
  const names = { holder: `E2E Held Ceremony ${stamp}`, target: `E2E Held Reception ${stamp}` };
  const pdf = uniqueFile("client-plans/", "wedding-day-plan.pdf");
  const photo = uniqueFile("questionnaires/weddings/", "held.png");
  await fakes.seedBlob({ url: pdf, body: Buffer.from("e2e held plan").toString("base64"), contentType: "application/pdf" });
  await fakes.seedBlob({ url: photo, body: Buffer.from("e2e held photo").toString("base64"), contentType: "image/png" });
  const own = JSON.stringify({ fullName: "E2E Page Held holder", gettingReady: "No" });
  const answers = {
    fullName: "E2E Page Held holder",
    email: holder.email,
    gettingReady: "Yes",
    inspirationFiles: JSON.stringify([{ url: photo, name: "held.png", size: 1 }]),
  };
  const at = new Date(Date.now() - 60_000).toISOString();
  // The target's own set held for review, which an accept onto it leaves held.
  const targetAt = new Date(Date.now() - 120_000).toISOString();
  await patchProject(holder.id, {
    status: "booked",
    project_name: names.holder,
    questionnaire_snapshot: own,
    ...heldColumns(answers, pdf, at),
  });
  await patchProject(target.id, {
    status: "booked",
    project_name: names.target,
    ...heldColumns({ fullName: "E2E Page Held target", gettingReady: "No" }, null, targetAt),
  });
  await newBooking(adminRequest, [holder, target], `E2E Held ${stamp}`);

  await page.goto(holder.page);
  const panel = page.locator("#held-answers");
  const status = page.locator("#held-answers-status");
  const answersFor = panel.getByLabel("Answers for");
  await expect(answersFor).toHaveValue(holder.id);
  await expect(answersFor.locator("option")).toHaveText([`${names.holder} (has answers)`, names.target]);

  await answersFor.selectOption(target.id);
  const asked = new Promise<string>((resolve) => {
    page.once("dialog", (d) => {
      resolve(d.message());
      void d.accept();
    });
  });
  await panel.getByRole("button", { name: "Accept", exact: true }).click();
  expect(await asked).toBe(
    `Accept these answers for ${names.target}? They're added to its answers and details, replacing any that differ, and a booked session moves to planning.`,
  );
  await expect(status.getByRole("status")).toHaveText(`Accepted. They're in ${names.target}'s answers now.`);
  await expect(panel).toHaveCount(0);

  // The target holds the answers, moved to Planning, with the plan PDF
  // listed; its own held set stays held.
  const onTarget = (await readProject(target.id, "status, questionnaire_snapshot, questionnaire_pending_at, documents")) as {
    status: string;
    questionnaire_snapshot: string;
    questionnaire_pending_at: string | null;
    documents: { type?: string; label?: string; url?: string }[];
  };
  expect(onTarget).toMatchObject({ status: "planning", questionnaire_snapshot: JSON.stringify(answers) });
  expect(Date.parse(String(onTarget.questionnaire_pending_at))).toBe(Date.parse(targetAt));
  expect(onTarget.documents.filter((d) => d.url === pdf)).toEqual([
    expect.objectContaining({ type: "questionnaire-pdf", label: "Wedding Day Plan" }),
  ]);
  // The holder's set is gone; its own answers and status are as they were.
  expect(
    await readProject(
      holder.id,
      "status, questionnaire_snapshot, questionnaire_pending, questionnaire_pending_at, questionnaire_pending_pdf",
    ),
  ).toEqual({
    status: "booked",
    questionnaire_snapshot: own,
    questionnaire_pending: null,
    questionnaire_pending_at: null,
    questionnaire_pending_pdf: null,
  });
  expect(await notesOf(holder.id)).toContain(`Held answers accepted onto ${names.target}.`);
  expect(await notesOf(target.id)).toContain(`Questionnaire answers accepted from ${names.holder}.`);

  // The set's files open from the target's page; the holder's links to them
  // (the ones its alert carried) answer not found.
  for (const url of [pdf, photo]) {
    expect((await adminRequest.get(fileHref(target.id, url), { maxRedirects: 0 })).status(), url).toBe(200);
    const gone = await adminRequest.get(fileHref(holder.id, url), { maxRedirects: 0 });
    expect(gone.status(), url).toBe(404);
    expect(await gone.text()).toBe("That file isn't available.");
  }
  await page.goto(target.page);
  await expect(page.locator(`a[href="${fileHref(target.id, photo)}"]`).first()).toBeAttached();
});

test("held answers on a booking's session of another service: 'Answers for' preselects the booking's session of the set's service", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const engagement = await newProject(adminRequest, "Held other engagement", { serviceType: "engagements-couples" });
  const wedding = await newProject(adminRequest, "Held other wedding", { email: engagement.email });
  const stamp = Date.now();
  const names = { engagement: `E2E Held Engagement ${stamp}`, wedding: `E2E Held Wedding ${stamp}` };
  // A weddings set held on the engagement (a link that named it).
  await patchProject(engagement.id, {
    status: "booked",
    project_name: names.engagement,
    ...heldColumns({ fullName: "E2E Page Held other", gettingReady: "Yes" }, null, new Date().toISOString()),
  });
  await patchProject(wedding.id, { status: "booked", project_name: names.wedding });
  await newBooking(adminRequest, [engagement, wedding], `E2E Held other ${stamp}`);

  await page.goto(engagement.page);
  const answersFor = page.locator("#held-answers").getByLabel("Answers for");
  await expect(answersFor.locator("option")).toHaveText([names.engagement, names.wedding]);
  await expect(answersFor).toHaveValue(wedding.id);
});

test("held answers on a booking's session: the list of what an Accept changes is that of the session picked", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const day = freeDay();
  const later = shiftDay(day, { days: 30 });
  const holder = await newProject(adminRequest, "Held list holder", { eventDate: day });
  const target = await newProject(adminRequest, "Held list target", { email: holder.email, eventDate: later });
  const stamp = Date.now();
  // Their answers agree with the holder, and a package is never theirs to say.
  await patchProject(holder.id, {
    status: "booked",
    project_name: `E2E Held list Ceremony ${stamp}`,
    guest_count: 80,
    ...heldColumns({ fullName: holder.name, eventDate: day, guestCount: "80", package: "Essentials" }, null, new Date().toISOString()),
  });
  await patchProject(target.id, { status: "booked", project_name: `E2E Held list Reception ${stamp}` });
  await newBooking(adminRequest, [holder, target], `E2E Held list ${stamp}`);

  await page.goto(holder.page);
  const panel = page.locator("#held-answers");
  await expect(panel.getByLabel("Answers for")).toHaveValue(holder.id);
  await expect(panel.getByText("Accept also changes:")).toHaveCount(0);
  // The select may not have woken up yet, so it's picked until the list shows.
  await expect(async () => {
    await panel.getByLabel("Answers for").selectOption(holder.id);
    await panel.getByLabel("Answers for").selectOption(target.id);
    await expect(heldList(page)).toHaveText(
      [`Date: from ${formatHumanDate(later)} to ${formatHumanDate(day)}`, "Guest count: from blank to 80"],
      { timeout: 2_000 },
    );
  }).toPass();
});

test("a booking welcome noted as sent moves the other sessions at Booked and says so, leaving a lead and an archived one", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const b = await engagementAndWedding(adminRequest, "page welcome", {
    label: `E2E Page welcome ${Date.now()}`,
    wedding: { status: "booked" },
    engagement: { status: "booked" },
  });
  const lead = await addSession(adminRequest, b.wedding, { serviceType: "maternity", status: "in-conversation" });
  const gone = await addSession(adminRequest, b.wedding, { serviceType: "family-portraits", status: "booked" });
  await patchProject(gone.id, { status: "archived" });
  const addedAt = new Date().toISOString();
  await bookingMoney(b.id, {
    contract_url: "https://links.example.com/contract",
    payments: [{ id: "r1", kind: "retainer", label: "Retainer", url: "https://links.example.com/r", paidAt: studioToday(), addedAt }],
  });

  await page.goto(`/admin/projects/${b.wedding.id}`);
  await expect(nextStep(page)).toContainText("Send the booking welcome");
  await nextStep(page).getByRole("button", { name: "Already sent" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Noted as sent." })).toContainText(
    `${b.engagement.session} moved to Contract signed too.`,
  );
  const statusOf = async (id: string) => (await readProject(id, "status")).status;
  expect(await statusOf(b.wedding.id)).toBe("contract-signed");
  expect(await statusOf(b.engagement.id)).toBe("contract-signed");
  expect(await statusOf(lead.id)).toBe("in-conversation");
  expect(await statusOf(gone.id)).toBe("archived");
});

test("compose: with two invoices open, each reminder link names its own, and one naming neither takes the usual one", async ({
  adminRequest,
  adminPage: page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "two invoices");
  const due = { i1: shiftDay(studioToday(), { days: 3 }), i2: shiftDay(studioToday(), { days: 6 }) };
  const url = { i1: "https://links.example.com/first", i2: "https://links.example.com/second" };
  await patchProject(p.id, {
    status: "booked",
    documents: (["i1", "i2"] as const).map((id) => ({
      id,
      type: "invoice",
      label: id === "i1" ? "Retainer" : "Balance",
      url: url[id],
      dueAt: due[id],
      uploadedBy: "julian",
    })),
  });
  // The one due first is the usual pick: for a payment that isn't there.
  for (const [pay, named] of [
    ["i2", "i2"],
    ["i1", "i1"],
    ["gone", "i1"],
  ] as const) {
    await page.goto(`${p.page}?compose=payment-reminder&pay=${pay}#compose`);
    const body = await emailBody(page);
    await expect.poll(() => richText(body), pay).toContain(`is due on ${formatHumanDate(due[named])}.`);
    const links = (await richLinks(body)).map((l) => l.href);
    expect(links, pay).toContain(url[named]);
    expect(links, pay).not.toContain(url[named === "i1" ? "i2" : "i1"]);
  }
});
