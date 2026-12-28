import type { APIRequestContext, Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, hasTestStore, magicLinkFor, type FakeCall } from "./support/fixtures";
import {
  addMessage,
  newProject as createProject,
  patchProject,
  readMessages,
  readProject,
  seedPlan,
  stampedAddress,
  type NewProjectOptions,
} from "./support/test-store";
import { ALERTS, VERIFIED, freshMessageId, receive, startThread } from "./support/inbound";
import { opened, rowOn as rowOf } from "./support/thread";
import {
  editor,
  formattingToolbar,
  noRichBox,
  replaceInRich,
  richHtml,
  richLinks,
  richText,
  writeRich,
} from "./support/rich-text";
import { autoProjectName } from "../../src/lib/project-name";
import { BLOB_STORE_HOST, uniqueFile } from "./support/blob";
import {
  clientNextStep,
  notedAsSent,
  stillReserving,
  type ClientStepContext,
  type ClientStepProject,
} from "../../src/lib/next-step";
import { EMAIL_TEMPLATES } from "../../src/lib/email/email-pipeline";
import { shootPassed } from "../../src/lib/shoot-passed";
import { portalReturnPath } from "../../src/lib/auth";
import { fileHref, fileKey, projectUploadFolder } from "../../src/lib/uploads";
import { planningCallFor, thankYouCalls } from "../../src/lib/project-links";
import { serviceTitle } from "../../src/lib/services-data";
import { LINK_WORDS } from "../../src/lib/labels";
import { formatHumanDate, settledEventDate, shiftDay, studioToday } from "../../src/lib/field-format";
import {
  CLIENT_STATUS_CLIENT_LABEL,
  shootStage,
  shownLabel,
  shownStatus,
  stageLine,
  stagesFor,
} from "../../src/lib/client-status";
import { advanceToLastSection, satisfyVisible } from "./support/questionnaire";
import { expectFitsPhone } from "./support/page-width";
import { AUTH_SECRET, formKeyFor } from "./support/auth-secret";
import { SignJWT } from "jose";

// The client's path through the portal: one next step per stage
// (clientNextStep in src/lib/next-step.ts), the project page in phone order
// with the shared stage tracker, sign-in returning to the page the client came
// from, a second photographer's call sheet, the owner's "View as client", and
// the owner's emails about what clients do in the portal. A stored file on any
// of those pages opens through the file route, never at its Blob address. The
// partner saved on a project walks the same path in their own role on it,
// and the thread names each of the couple as the reader sees them. The
// couple write to Julian in a box that takes formatting (its HTML cleaned on
// the server, its text derived there), and the plan Julian writes the same
// way reaches the portal as he formatted it, its links named. The rules
// are checked directly; the pages against the test store.

const TODAY = "2026-11-25";
const OWNER = "owner@example.com"; // INQUIRY_TO in playwright.config.ts
const ctx = (over: Partial<ClientStepContext> = {}): ClientStepContext => ({
  today: TODAY,
  discoveryCallUrl: "https://book.example.com/discovery",
  planningCall: { kind: "timeline", url: "https://book.example.com/timeline" },
  reviewUrl: "https://reviews.example.com/julian",
  questionnaireUrl: "/questionnaire/weddings?project=p",
  ...over,
});
const own = (type: string, more: Record<string, string> = {}) => ({
  type,
  url: `https://links.example.com/${type}`,
  uploadedBy: "julian",
  ...more,
});
const step = (p: Omit<ClientStepProject, "id">, c = ctx()) => clientNextStep({ id: "p", ...p }, c);

test("client next step: one per stage, from booking the call to the review", () => {
  expect(step({ status: "new-inquiry" })).toMatchObject({
    title: "Book a discovery call",
    action: { href: "https://book.example.com/discovery", external: true },
  });
  expect(step({ status: "responded" }, ctx({ discoveryCallUrl: undefined }))).toEqual({
    title: "I'll be in touch soon",
    detail: "I read every inquiry and reply myself.",
  });
  // Talked, with no proposal on the project: what happens when they're ready.
  const whenReady = "When you're ready to book, I'll send your contract and the invoice for the retainer.";
  expect(step({ status: "in-conversation" })).toEqual({ title: "We're working out the details", detail: whenReady });
  // The contract already on the project isn't promised again.
  expect(step({ status: "in-conversation", documents: [own("contract")] })?.detail ?? "").not.toContain("I'll send your contract");
  // A proposal sent without a call: ready, not a call to book.
  expect(step({ status: "responded", documents: [own("proposal")] })).toMatchObject({
    title: "Your proposal is ready",
    action: { label: "View your proposal" },
  });
  // The proposal link on before the email that carries it: it's ready.
  expect(step({ status: "in-conversation", documents: [own("proposal")] })).toMatchObject({
    title: "Your proposal is ready",
    action: { label: "View your proposal", href: "https://links.example.com/proposal" },
  });

  // The proposal, with the date held.
  expect(step({ status: "proposal-sent", documents: [own("proposal")] }, ctx({ holdUntil: "2026-12-02" }))).toMatchObject({
    title: "Your proposal is ready",
    detail: "I'm holding your date until December 2, 2026.",
    action: { label: "View your proposal", href: "https://links.example.com/proposal" },
  });
  // Sent with no proposal link on the project: the quote is in their email.
  expect(step({ status: "proposal-sent", proposalSent: true }, ctx({ holdUntil: "2026-12-02" }))).toEqual({
    title: "Your quote is in your email",
    detail: "I'm holding your date until December 2, 2026.",
  });
  // A proposal the client uploaded isn't Julian's.
  expect(step({ status: "proposal-sent", documents: [own("proposal", { uploadedBy: "client" })] })?.title).toBe(
    "We're working out the details",
  );
  // Set to Quote sent by hand, nothing emailed and no link: the held line
  // comes first.
  expect(step({ status: "proposal-sent" }, ctx({ holdUntil: "2026-12-02" }))).toEqual({
    title: "We're working out the details",
    detail: `I'm holding your date until December 2, 2026. ${whenReady}`,
  });
  expect(step({ status: "proposal-sent" })).toEqual({ title: "We're working out the details", detail: whenReady });

  // Reserving the date: the contract, then the retainer, with how to pay.
  expect(
    step(
      { status: "booked", documents: [own("contract"), own("invoice", { dueAt: "2026-12-01" })] },
      ctx({ paymentLine: "Pay by Zelle." }),
    ),
  ).toMatchObject({
    title: "Sign your contract and pay the retainer",
    detail: "The retainer is due December 1, 2026. Pay by Zelle. Your date is reserved once both are in.",
    action: { label: "Sign the contract", href: "https://links.example.com/contract" },
    secondary: { label: "Pay the retainer", href: "https://links.example.com/invoice" },
  });
  expect(step({ status: "booked" })?.title).toBe("Your contract is on its way");
  // The invoice can come before the contract: it's payable, or paid.
  expect(step({ status: "booked", documents: [own("invoice", { dueAt: "2026-12-01" })] })).toMatchObject({
    title: "Your contract is on its way",
    detail: "The retainer is due December 1, 2026.",
    secondary: { label: "Pay the retainer", href: "https://links.example.com/invoice" },
  });
  expect(step({ status: "booked", documents: [own("invoice", { paidAt: "2026-11-20" })] })).toEqual({
    title: "Your retainer is in",
    detail: "Thank you. Your contract is on its way.",
  });
  // An overdue retainer says it was due.
  expect(step({ status: "booked", documents: [own("contract"), own("invoice", { dueAt: "2026-11-20" })] })?.detail).toBe(
    "The retainer was due November 20, 2026. Your date is reserved once both are in.",
  );
  // The retainer is the invoice the contract email names (openInvoice): one
  // due now before one due later.
  expect(
    step({
      status: "booked",
      documents: [
        own("contract"),
        own("invoice", { dueAt: "2027-05-01", url: "https://links.example.com/balance" }),
        own("invoice", { url: "https://links.example.com/retainer" }),
      ],
    })?.secondary?.href,
  ).toBe("https://links.example.com/retainer");
  // A contract with no invoice yet asks only for the signature.
  expect(step({ status: "booked", documents: [own("contract")] }, ctx({ paymentLine: "Pay by card." }))).toEqual({
    title: "Sign your contract",
    detail: "The invoice for the retainer is on its way.",
    action: { label: "Sign the contract", href: "https://links.example.com/contract", external: true },
  });
  // Julian's contract on a lead means they said yes: the date is being
  // reserved (stillReserving), and the step asks them to sign and pay.
  for (const status of ["new-inquiry", "in-conversation", "proposal-sent"]) {
    const documents = [own("contract"), own("invoice")];
    expect(stillReserving({ status, documents }, false, TODAY), status).toBe(true);
    expect(stillReserving({ status, documents: [own("invoice")] }, false, TODAY), status).toBe(false);
    expect(step({ status, documents, reserving: true })?.title, status).toBe("Sign your contract and pay the retainer");
  }
  // Paid, a lead still reads Reserving your date until the welcome goes out.
  expect(
    stillReserving({ status: "in-conversation", documents: [own("contract"), own("invoice", { paidAt: "2026-11-20" })] }, false, TODAY),
  ).toBe(true);
  // Once one is paid, the date is reserved: no ask to pay, and a balance
  // left open isn't called the retainer.
  const paid = step({
    status: "booked",
    documents: [
      own("contract"),
      own("invoice", { paidAt: "2026-11-20" }),
      own("invoice", { dueAt: "2027-06-01", url: "https://links.example.com/balance" }),
    ],
  });
  expect(paid).toMatchObject({ title: "Your retainer is in", action: { label: "View your contract" } });
  expect(paid?.secondary).toBeUndefined();
  expect(paid?.detail).not.toMatch(/retainer is due|Pay/);

  expect(step({ status: "contract-signed", eventDate: "2027-06-12" })).toEqual({
    title: "You're booked",
    detail: "June 12, 2027 is yours. Your planning questionnaire is below whenever you're ready, and I'll remind you closer to the day.",
  });
  // Inside the two months before the shoot the questionnaire is due soon,
  // and the week of it, the step is the shoot itself.
  expect(step({ status: "contract-signed", eventDate: "2026-12-20" })?.detail).toBe(
    "December 20, 2026 is yours. Your planning questionnaire is below whenever you're ready, and I'll remind you soon.",
  );
  expect(step({ status: "contract-signed", eventDate: "2026-11-26" })?.title).toBe("Your shoot is tomorrow");
  expect(step({ status: "planning", eventDate: "2026-11-26", questionnaireSnapshot: "{}" })?.title).toBe(
    "Your shoot is tomorrow",
  );
  // Answers sent before the booking aren't asked for again.
  expect(step({ status: "contract-signed", questionnaireSnapshot: "{}" })?.detail).toBe(
    "You're all set. I'll be in touch to plan closer to the day.",
  );
  // A date that's settled is named; a hedge isn't.
  expect(settledEventDate("2027-06-12")).toBe("June 12, 2027");
  expect(settledEventDate("fall 2027")).toBe("Fall 2027");
  expect(settledEventDate("June 2027")).toBe("June 2027");
  expect(settledEventDate("Nov 20-21, 2026")).toBe("Nov 20-21, 2026");
  expect(settledEventDate("2027")).toBe("2027");
  for (const hedge of ["TBD June 6, 2027", "June or July 2027", "sometime in 2027", "TBD", ""]) {
    expect(settledEventDate(hedge), hedge).toBe("");
  }
  expect(step({ status: "contract-signed", eventDate: "TBD June 6, 2027" }, ctx({ questionnaireUrl: undefined }))?.detail).toBe(
    "You're all set. I'll be in touch to plan closer to the day.",
  );
  // Text with no year names no date.
  expect(step({ status: "contract-signed", eventDate: "TBD" }, ctx({ questionnaireUrl: undefined }))?.detail).toBe(
    "You're all set. I'll be in touch to plan closer to the day.",
  );
  // A date given as text is named as they gave it.
  expect(step({ status: "contract-signed", eventDate: "Fall 2027" }, ctx({ questionnaireUrl: undefined }))?.detail).toBe(
    "Fall 2027 is yours. I'll be in touch to plan closer to the day.",
  );
  // A service with no questionnaire isn't promised one.
  expect(step({ status: "contract-signed" }, ctx({ questionnaireUrl: undefined }))?.detail).toBe(
    "You're all set. I'll be in touch to plan closer to the day.",
  );

  // Planning: the questionnaire, then the call that plans the day, then the
  // timeline once it's on the project.
  expect(step({ status: "planning" })).toMatchObject({
    title: "Fill in your planning questionnaire",
    action: { href: "/questionnaire/weddings?project=p" },
  });
  expect(step({ status: "planning", questionnaireSnapshot: "{}" })).toMatchObject({
    title: "Book your timeline call",
    action: { href: "https://book.example.com/timeline" },
  });
  expect(
    step(
      { status: "planning", questionnaireSnapshot: "{}" },
      ctx({ planningCall: { kind: "planning", url: "https://book.example.com/planning" } }),
    ),
  ).toMatchObject({ title: "Book your planning call", action: { href: "https://book.example.com/planning" } });
  expect(step({ status: "planning", questionnaireSnapshot: "{}", documents: [own("timeline")] })).toMatchObject({
    title: "Your timeline is ready",
    action: { label: "View your timeline", href: "https://links.example.com/timeline" },
  });
  // The wedding timeline call is for a wedding or its film; every other
  // service books the planning call.
  const calls = {
    planningCall: { label: "Book a planning call", url: "https://book.example.com/planning" },
    weddingTimelineCall: { label: "Book a wedding timeline call", url: "https://book.example.com/timeline" },
  };
  expect(planningCallFor("wedding-films", calls).kind).toBe("timeline");
  expect(planningCallFor("newborn", calls)).toMatchObject({ kind: "planning", url: "https://book.example.com/planning" });
  // The thank-you page offers that one first, then the others that fit.
  const walk = { label: "Book a venue walkthrough", url: "https://book.example.com/walkthrough" };
  const labels = (service: string) => thankYouCalls(service, { ...calls, venueWalkthrough: walk }).map((c) => c.label);
  expect(labels("weddings")).toEqual(["Book a wedding timeline call", "Book a planning call", "Book a venue walkthrough"]);
  expect(labels("wedding-films")).toEqual(["Book a wedding timeline call", "Book a planning call"]);
  expect(labels("newborn")).toEqual(["Book a planning call"]);

  // A booked project the questionnaire moved on before the booking was done
  // is still reserving its date until the welcome goes out or an invoice is
  // paid (stillReserving): in Planning, and in Scheduled up to the shoot, as
  // the owner's step reads it. Its step asks for the contract and retainer.
  const unbooked = [own("contract"), own("invoice", { dueAt: "2026-12-01" })];
  expect(stillReserving({ status: "planning", documents: unbooked }, false, TODAY)).toBe(true);
  expect(stillReserving({ status: "scheduled", eventDate: "2026-12-20", documents: unbooked }, false, TODAY)).toBe(true);
  expect(stillReserving({ status: "scheduled", eventDate: "2026-11-20", documents: unbooked }, false, TODAY)).toBe(false);
  expect(stillReserving({ status: "planning", eventDate: "2026-11-20", documents: unbooked }, false, TODAY)).toBe(true);
  expect(stillReserving({ status: "planning", documents: unbooked }, true, TODAY)).toBe(false);
  expect(
    stillReserving({ status: "planning", documents: [own("contract"), own("invoice", { paidAt: "2026-11-20" })] }, false, TODAY),
  ).toBe(false);
  // Once it held Booked, either piece alone still leaves the booking open, so
  // the other is asked for; a lone invoice on a project never booked isn't a
  // booking.
  const wasBooked = [{ status: "booked" }, { status: "planning" }];
  expect(stillReserving({ status: "planning", documents: [own("invoice")], statusHistory: wasBooked }, false, TODAY)).toBe(true);
  expect(stillReserving({ status: "planning", documents: [own("contract")], statusHistory: wasBooked }, false, TODAY)).toBe(true);
  expect(stillReserving({ status: "planning", documents: [own("invoice")] }, false, TODAY)).toBe(false);
  expect(step({ status: "planning", documents: [own("contract")], reserving: true })?.title).toBe("Sign your contract");
  // Contract signed set by hand confirms the booking, unless it was set back.
  const signed = [{ status: "booked" }, { status: "contract-signed" }, { status: "planning" }];
  expect(stillReserving({ status: "planning", documents: unbooked, statusHistory: signed }, false, TODAY)).toBe(false);
  const setBack = [{ status: "booked" }, { status: "contract-signed" }, { status: "booked" }, { status: "planning" }];
  expect(stillReserving({ status: "planning", documents: unbooked, statusHistory: setBack }, false, TODAY)).toBe(true);
  expect(
    stillReserving(
      {
        status: "proposal-sent",
        documents: [own("contract")],
        statusHistory: [{ status: "contract-signed" }, { status: "proposal-sent" }],
      },
      false,
      TODAY,
    ),
  ).toBe(true);
  // A note filed while it sat at Contract signed isn't a move.
  expect(
    stillReserving(
      {
        status: "planning",
        documents: unbooked,
        statusHistory: [{ status: "booked" }, { status: "contract-signed", kind: "note" }, { status: "planning" }],
      },
      false,
      TODAY,
    ),
  ).toBe(true);
  // Booked itself, and the stages after the shoot, aren't a detour.
  expect(stillReserving({ status: "booked", documents: unbooked }, false, TODAY)).toBe(false);
  expect(stillReserving({ status: "editing", documents: unbooked }, false, TODAY)).toBe(false);
  expect(step({ status: "planning", questionnaireSnapshot: "{}", documents: unbooked, reserving: true })?.title).toBe(
    "Sign your contract and pay the retainer",
  );
  expect(step({ status: "scheduled", eventDate: "2026-12-20", documents: unbooked, reserving: true })?.title).toBe(
    "Sign your contract and pay the retainer",
  );
  expect(step({ status: "planning", questionnaireSnapshot: "{}", documents: unbooked })?.title).toBe(
    "Book your timeline call",
  );
  // The tracker and the status stay at Reserving your date meanwhile.
  expect(stageLine({ status: "planning", reserving: true })).toMatch(/: Reserving your date$/);
  expect(shownStatus({ status: "planning", reserving: true })).toBe("booked");
  // A second photographer's tracker leaves out the sales steps.
  const shared = shootStage({
    status: "scheduled",
    statusHistory: [{ status: "new-inquiry" }, { status: "in-conversation" }, { status: "proposal-sent" }, { status: "booked" }],
    calls: { discovery: { heldAt: "2026-10-01" } },
    documents: [{ type: "proposal" }],
    reserving: true,
  });
  // Before the booking (or closed before it) there's no stage to show them,
  // and the badge says only whether it's still on.
  expect(shownLabel(shootStage({ status: "booked" }), "booked")).toBe("In progress");
  expect(shownLabel(shootStage({ status: "lost", statusHistory: [{ status: "booked" }] }), "lost")).toBe("Closed");
  expect(shootStage({ status: "proposal-sent" }).status).toBeUndefined();
  expect(shootStage({ status: "booked", statusHistory: [{ status: "booked" }] }).status).toBeUndefined();
  expect(shootStage({ status: "lost", statusHistory: [{ status: "booked" }, { status: "lost" }] }).status).toBeUndefined();
  expect(
    stageLine(shootStage({ status: "archived", statusHistory: [{ status: "booked" }, { status: "planning" }, { status: "archived" }] })),
  ).toBe("Closed at Planning");
  expect(stagesFor(shared).stages.map((s) => s.key)).not.toContain("call");
  expect(stagesFor(shared).stages.map((s) => s.key)).not.toContain("proposal");
  expect(shared.reserving).toBeUndefined();

  // A shoot already past: what comes after it, whatever the planning left.
  expect(step({ status: "planning", eventDate: "2026-11-20", questionnaireSnapshot: "{}" })?.title).toBe(
    "I'm editing your photos",
  );
  expect(step({ status: "contract-signed", eventDate: "2026-11-20" })?.title).toBe("I'm editing your photos");
  // The status and tracker say so too (shootPassed), once nothing is being
  // reserved.
  expect(shootPassed({ status: "planning", eventDate: "2026-11-20" }, TODAY)).toBe(true);
  expect(shootPassed({ status: "scheduled", eventDate: "2026-11-25" }, TODAY)).toBe(false);
  expect(shootPassed({ status: "editing", eventDate: "2026-11-20" }, TODAY)).toBe(false);
  expect(shootPassed({ status: "planning", eventDate: "June 6-7, 2027" }, TODAY)).toBe(false);
  expect(shownStatus({ status: "planning", shot: true })).toBe("shot");
  expect(stageLine({ status: "planning", shot: true })).toMatch(/: Editing$/);
  // A date still being reserved reads first for the client; a second
  // photographer goes by the shoot date alone.
  expect(shownStatus({ status: "planning", reserving: true, shot: true })).toBe("booked");
  expect(stageLine(shootStage({ status: "planning", reserving: true, shot: true }))).toMatch(/: Editing$/);

  // The shoot, said by how soon it is.
  expect(step({ status: "scheduled", eventDate: "2026-11-25" })?.title).toBe("Your shoot is today");
  expect(step({ status: "scheduled", eventDate: "2026-11-26" })?.title).toBe("Your shoot is tomorrow");
  expect(step({ status: "scheduled", eventDate: "2026-11-28" })?.title).toBe("Your shoot is on Saturday");
  expect(step({ status: "scheduled", eventDate: "2026-12-20", documents: [own("timeline")] })).toMatchObject({
    title: "Your shoot is on December 20, 2026",
    detail: "Write to me here with anything that changes.",
    action: { label: "View your timeline" },
  });
  // A date the site can't read as one day still gets the timeline.
  expect(step({ status: "scheduled", eventDate: "June 6-7, 2027", documents: [own("timeline")] })).toMatchObject({
    title: "Your shoot is on the calendar",
    action: { label: "View your timeline" },
  });
  // The plan is pointed to only when there is one: a cleared plan ("") isn't.
  expect(step({ status: "scheduled", eventDate: "2026-12-20", planSummary: "Ceremony at four." })?.detail).toBe(
    "Your plan is below. Write to me here with anything that changes.",
  );
  for (const planSummary of ["", "  ", undefined]) {
    expect(step({ status: "scheduled", eventDate: "2026-12-20", planSummary })?.detail).toBe(
      "Write to me here with anything that changes.",
    );
  }

  // Editing, the highlights, the gallery and any open invoice, then the review.
  expect(step({ status: "editing" })?.title).toBe("I'm editing your photos");
  expect(step({ status: "editing", documents: [own("highlights")] })?.action?.label).toBe("View your highlights");
  expect(
    step({ status: "delivered", documents: [own("gallery"), own("invoice", { dueAt: "2026-12-10" })] }),
  ).toMatchObject({
    title: "Your gallery is ready",
    action: { label: "View your gallery" },
    secondary: { label: "Pay the invoice" },
  });
  // More than one invoice open says how many.
  expect(
    step({ status: "delivered", documents: [own("gallery"), own("invoice"), own("invoice", { dueAt: "2026-12-10" })] })?.detail,
  ).toBe("There are 2 invoices still open.");
  // Delivered with no gallery link on the project: it's in their email.
  expect(step({ status: "delivered" }, ctx({ galleryLoginUrl: "https://gallery.example.com/client" }))).toMatchObject({
    title: "Your gallery is ready",
    detail: "The link is in your email.",
    action: { label: "Sign in to your galleries", href: "https://gallery.example.com/client" },
  });
  expect(step({ status: "delivered", documents: [own("invoice")] }, ctx({ paymentLine: "Pay by Zelle." }))).toMatchObject({
    detail: "The link is in your email. There's one invoice still open. Pay by Zelle.",
    secondary: { label: "Pay the invoice" },
  });
  // Complete with the balance still open keeps it on the card.
  expect(
    step({ status: "complete", documents: [own("gallery"), own("invoice", { dueAt: "2026-11-10" })] }, ctx({ paymentLine: "Pay by Zelle." })),
  ).toMatchObject({
    title: "Leave a review",
    detail:
      "If you loved your photos, a few words help the next client find me. There's one invoice still open. It was due November 10, 2026. Pay by Zelle.",
    secondary: { label: "Pay the invoice", href: "https://links.example.com/invoice" },
  });
  // Complete keeps the way back to the photos.
  expect(step({ status: "complete" }, ctx({ galleryLoginUrl: "https://gallery.example.com/client" }))?.secondary).toEqual({
    label: "Sign in to your galleries",
    href: "https://gallery.example.com/client",
    external: true,
  });
  // An overdue balance says so.
  expect(step({ status: "delivered", documents: [own("gallery"), own("invoice", { dueAt: "2026-11-10" })] })?.detail).toBe(
    "There's one invoice still open. It was due November 10, 2026.",
  );
  // A call to book reads right for someone who already booked it.
  expect(step({ status: "new-inquiry" })?.detail).toMatch(/Already booked\? I'll see you then\.$/);
  expect(step({ status: "complete", documents: [own("gallery")] })).toMatchObject({
    title: "Leave a review",
    action: { href: "https://reviews.example.com/julian" },
    secondary: { label: "View your gallery" },
  });
  // A closed project has no step.
  expect(step({ status: "lost" })).toBeUndefined();
});

// What a project hands over is worked out from its service and its package
// (src/lib/deliveries.ts): a gallery, a full film, or with Solo Hybrid both.
// The card goes by what's out: Julian's links, and while he's still editing
// what he emailed with no link on the project.
const PHOTOS = { serviceType: "weddings", package: "Silver" };
const FILM = { serviceType: "wedding-films", package: "Story Film" };
const HYBRID = { serviceType: "wedding-films", package: "Solo Hybrid" };
type Handed = "highlights" | "highlight-film" | "gallery" | "film";
const linksOf = (...types: Handed[]) => types.map((type) => own(type));
const viewOf = (type: Handed) => `https://links.example.com/${type}`;
// The card as its title, its line and its buttons' words.
const cardOf = (p: Omit<ClientStepProject, "id">, c = ctx()) => {
  const card = step(p, c);
  return [card?.title, card?.detail, card?.action?.label, card?.secondary?.label];
};
const FILM_LINE = "Watch it whenever you like.";
const PHOTO_LINE = "View, download and share your photos.";

test("client next step: while a film is edited, and while photos and a film both are", () => {
  for (const status of ["shot", "editing"]) {
    const film = (...on: Handed[]) => cardOf({ ...FILM, status, documents: linksOf(...on) });
    expect(film()).toEqual(["I'm editing your film", "I'll email you the moment it's ready.", undefined, undefined]);
    expect(film("highlight-film")).toEqual([
      "Your highlight film is ready",
      "Your full film comes next.",
      "Watch your highlight film",
      undefined,
    ]);
    expect(film("highlights")).toEqual([
      "Your highlights are ready",
      "A first look while I finish your full film.",
      "View your highlights",
      undefined,
    ]);

    const both = (...on: Handed[]) => cardOf({ ...HYBRID, status, documents: linksOf(...on) });
    expect(both()).toEqual([
      "I'm editing your photos and film",
      "I'll email you the moment they're ready.",
      undefined,
      undefined,
    ]);
    const highlights = [
      "Your highlights are ready",
      "A first look while I finish your gallery and full film.",
      "View your highlights",
      undefined,
    ];
    const highlightFilm = [
      "Your highlight film is ready",
      "Your gallery and full film come next.",
      "Watch your highlight film",
      undefined,
    ];
    expect(both("highlights")).toEqual(highlights);
    expect(both("highlight-film")).toEqual(highlightFilm);
    // Both first looks: the one added last has the card.
    expect(both("highlights", "highlight-film")).toEqual(highlightFilm);
    expect(both("highlight-film", "highlights")).toEqual(highlights);
    // The gallery first, the highlights before it or not.
    const gallery = ["Your gallery is ready", `${PHOTO_LINE} Your full film comes next.`, "View your gallery", undefined];
    expect(both("gallery")).toEqual(gallery);
    expect(both("highlights", "gallery")).toEqual(gallery);
    expect(both("gallery", "highlight-film")).toEqual([
      "Your highlight film is ready",
      "Your full film comes next.",
      "Watch your highlight film",
      "View your gallery",
    ]);
    // The full film first, the highlight film before it or not.
    const fullFilm = ["Your full film is ready", `${FILM_LINE} Your gallery comes next.`, "Watch your full film", undefined];
    expect(both("film")).toEqual(fullFilm);
    expect(both("highlight-film", "film")).toEqual(fullFilm);
    expect(both("film", "highlights")).toEqual([
      "Your highlights are ready",
      "A first look while I finish your gallery.",
      "View your highlights",
      "Watch your full film",
    ]);

    // A film added to a photo project.
    const photos = (...on: Handed[]) => cardOf({ ...PHOTOS, status, documents: linksOf(...on) });
    expect(photos("highlight-film")).toEqual([
      "Your highlight film is ready",
      "Your gallery comes next.",
      "Watch your highlight film",
      undefined,
    ]);
    expect(photos("film")).toEqual(fullFilm);
    expect(photos("highlights")[1]).toBe("A first look while I finish your gallery.");
  }
  // The shoot passed with the status still before it reads the same way.
  expect(cardOf({ ...FILM, status: "scheduled", eventDate: "2026-11-20" })[0]).toBe("I'm editing your film");
  expect(cardOf({ ...HYBRID, status: "planning", eventDate: "2026-11-20" })[0]).toBe("I'm editing your photos and film");
});

test("client next step: back at Editing with everything out, the card says what's ready and nothing comes next", () => {
  const card = (p: typeof PHOTOS, ...on: Handed[]) => cardOf({ ...p, status: "editing", documents: linksOf(...on) });
  expect(card(PHOTOS, "highlights", "gallery")).toEqual(["Your gallery is ready", PHOTO_LINE, "View your gallery", undefined]);
  expect(card(PHOTOS, "gallery", "highlight-film")).toEqual([
    "Your highlight film is ready",
    FILM_LINE,
    "Watch your highlight film",
    "View your gallery",
  ]);
  expect(card(FILM, "highlight-film", "film")).toEqual(["Your full film is ready", FILM_LINE, "Watch your full film", undefined]);
  expect(card(HYBRID, "film", "gallery")).toEqual([
    "Your gallery is ready",
    PHOTO_LINE,
    "View your gallery",
    "Watch your full film",
  ]);
});

test("client next step: a gallery or a full film emailed with no link on the project never comes next", () => {
  const signedIn = ctx({ galleryLoginUrl: "https://gallery.example.com/client" });
  const card = (
    p: typeof PHOTOS,
    emailed: NonNullable<ClientStepProject["deliveriesEmailed"]>,
    ...on: Handed[]
  ) => cardOf({ ...p, status: "editing", documents: linksOf(...on), deliveriesEmailed: emailed }, signedIn);
  const SIGN_IN = "Sign in to your galleries";
  // The gallery went first, its address typed into the email.
  expect(card(HYBRID, ["gallery"])).toEqual([
    "Your gallery is ready",
    "The link is in your email. Your full film comes next.",
    SIGN_IN,
    undefined,
  ]);
  expect(card(HYBRID, ["gallery"], "highlight-film")).toEqual([
    "Your highlight film is ready",
    "Your full film comes next.",
    "Watch your highlight film",
    undefined,
  ]);
  // Then the full film's link, which leads with nothing to come.
  expect(card(HYBRID, ["gallery"], "film")).toEqual(["Your full film is ready", FILM_LINE, "Watch your full film", undefined]);
  // The other way round. The gallery sign-in holds no films.
  expect(card(HYBRID, ["film"])).toEqual([
    "Your full film is ready",
    "The link is in your email. Your gallery comes next.",
    undefined,
    undefined,
  ]);
  expect(card(HYBRID, ["film"], "highlights")[1]).toBe("A first look while I finish your gallery.");
  expect(card(HYBRID, ["film"], "gallery")).toEqual(["Your gallery is ready", PHOTO_LINE, "View your gallery", undefined]);
  // A first look drops out once what it looks ahead to went by email.
  expect(card(HYBRID, ["gallery"], "highlights")[0]).toBe("Your gallery is ready");
  expect(card(HYBRID, ["film"], "highlight-film")[0]).toBe("Your full film is ready");
  // Both went, or the only one owed.
  expect(card(HYBRID, ["gallery", "film"])).toEqual([
    "Your gallery and full film are ready",
    "The links are in your email.",
    SIGN_IN,
    undefined,
  ]);
  expect(card(PHOTOS, ["gallery"])).toEqual(["Your gallery is ready", "The link is in your email.", SIGN_IN, undefined]);
  expect(card(FILM, ["film"])).toEqual(["Your full film is ready", "The link is in your email.", undefined, undefined]);
});

test("client next step: delivered, by the links on the project, a film's button opening the newest", () => {
  const signedIn = ctx({ galleryLoginUrl: "https://gallery.example.com/client" });
  const delivered = (p: typeof PHOTOS, documents: ReturnType<typeof own>[], c = signedIn) =>
    cardOf({ ...p, status: "delivered", documents }, c);
  const FULL = ["Your full film is ready", FILM_LINE, "Watch your full film", undefined];
  const GALLERY = ["Your gallery is ready", PHOTO_LINE, "View your gallery", undefined];
  expect(delivered(FILM, linksOf("highlight-film", "film"))).toEqual(FULL);
  expect(delivered(PHOTOS, linksOf("gallery", "highlight-film"))).toEqual(GALLERY);
  // A film project handed over with a Gallery link keeps it, and one of a
  // Solo Hybrid's two reads alone, with nothing to come.
  expect(delivered(FILM, linksOf("gallery"))).toEqual(GALLERY);
  expect(delivered(HYBRID, linksOf("gallery"))).toEqual(GALLERY);
  expect(delivered(HYBRID, linksOf("film"))).toEqual(FULL);
  // Both on, whatever is owed: the one added last, then the other.
  const both = "Your gallery and full film are ready";
  const bothLine = "Look through your photos and watch your film whenever you like.";
  for (const p of [HYBRID, PHOTOS]) {
    expect(delivered(p, linksOf("gallery", "film"))).toEqual([both, bothLine, "Watch your full film", "View your gallery"]);
    expect(delivered(p, linksOf("film", "gallery"))).toEqual([both, bothLine, "View your gallery", "Watch your full film"]);
  }
  // An invoice open takes the line and the second button.
  const invoice = own("invoice", { dueAt: "2026-12-10" });
  const open = "There's one invoice still open. It is due December 10, 2026.";
  expect(delivered(FILM, [own("film"), invoice])).toEqual([FULL[0], open, "Watch your full film", "Pay the invoice"]);
  expect(delivered(HYBRID, [own("gallery"), own("film"), invoice])).toEqual([
    both,
    open,
    "Watch your full film",
    "Pay the invoice",
  ]);
  // None on the project: in their email, by what's owed. The gallery sign-in
  // has no films, so a film-only project doesn't get it.
  expect(delivered(FILM, [])).toEqual(["Your full film is ready", "The link is in your email.", undefined, undefined]);
  expect(delivered(FILM, [invoice])).toEqual([
    "Your full film is ready",
    `The link is in your email. ${open}`,
    undefined,
    "Pay the invoice",
  ]);
  expect(delivered(HYBRID, [])).toEqual([both, "The links are in your email.", "Sign in to your galleries", undefined]);
  expect(delivered(PHOTOS, linksOf("highlight-film"))).toEqual([
    "Your gallery is ready",
    "The link is in your email.",
    "Sign in to your galleries",
    undefined,
  ]);

  // Several full films read as one, and the button opens the newest, in a new
  // tab. A client's own upload is never Julian's.
  const newest = "https://links.example.com/film-two";
  const several = [own("film"), own("film", { url: newest })];
  expect(step({ ...FILM, status: "delivered", documents: several })?.action).toEqual({
    label: "Watch your full film",
    href: newest,
    external: true,
  });
  expect(
    step({ ...FILM, status: "editing", documents: [own("highlight-film"), own("highlight-film", { url: newest })] })?.action,
  ).toEqual({ label: "Watch your highlight film", href: newest, external: true });
  expect(step({ ...FILM, status: "delivered", documents: [own("film", { uploadedBy: "client" })] })?.action).toBeUndefined();
});

test("client next step: complete, asked about their film, their photos or both, with the way back to them", () => {
  const signedIn = ctx({ galleryLoginUrl: "https://gallery.example.com/client" });
  const loved = (what: string) => `If you loved your ${what}, a few words help the next client find me.`;
  const complete = (p: typeof PHOTOS, ...on: Handed[]) =>
    step({ ...p, status: "complete", documents: linksOf(...on) }, signedIn);
  // By what's on, else by what's owed.
  expect(complete(PHOTOS, "gallery")?.detail).toBe(loved("photos"));
  expect(complete(FILM, "film")?.detail).toBe(loved("film"));
  expect(complete(HYBRID, "film", "gallery")?.detail).toBe(loved("photos and film"));
  expect(complete(FILM, "gallery")?.detail).toBe(loved("photos"));
  expect(complete(PHOTOS)?.detail).toBe(loved("photos"));
  expect(complete(FILM)?.detail).toBe(loved("film"));
  expect(complete(HYBRID)?.detail).toBe(loved("photos and film"));
  // The second button: the one added last, so a film added late has its own.
  expect(complete(PHOTOS, "gallery", "film")?.secondary).toEqual({
    label: "Watch your full film",
    href: viewOf("film"),
    external: true,
  });
  expect(complete(HYBRID, "film", "gallery")?.secondary?.label).toBe("View your gallery");
  // With none on, the gallery sign-in, unless it's a film alone.
  expect(complete(HYBRID)?.secondary?.label).toBe("Sign in to your galleries");
  expect(complete(FILM)?.secondary).toBeUndefined();
  expect(complete(FILM, "highlight-film")?.secondary).toBeUndefined();
});

test("client next step: a stored contract or invoice opens through the file route, a Square link as it is", () => {
  const stored = (type: string, name: string, more: Record<string, string> = {}) =>
    own(type, { url: `https://${BLOB_STORE_HOST}/portal/${name}`, ...more });
  const contract = stored("contract", "contract-abc.pdf");
  const invoice = stored("invoice", "invoice-abc.pdf", { dueAt: "2026-12-01" });
  // The step helper's project id is "p".
  const link = (url: string) => `/files/p/${fileKey(url)}`;

  // Booked, with the contract: both buttons open the stored files, and both
  // still leave the page (the owner's preview keeps them).
  expect(step({ status: "booked", documents: [contract, invoice] })).toMatchObject({
    action: { label: "Sign the contract", href: link(contract.url), external: true },
    secondary: { label: "Pay the retainer", href: link(invoice.url), external: true },
  });
  // Before the contract, the retainer on its own.
  expect(step({ status: "booked", documents: [invoice] })?.secondary).toEqual({
    label: "Pay the retainer",
    href: link(invoice.url),
    external: true,
    pays: "now",
  });
  // After delivery, the invoice still open.
  expect(step({ status: "delivered", documents: [own("gallery"), invoice] })?.secondary).toEqual({
    label: "Pay the invoice",
    href: link(invoice.url),
    external: true,
    pays: "now",
  });
  // A Square invoice is its own link.
  const square = own("invoice", { url: "https://square.link/u/abc123" });
  expect(step({ status: "booked", documents: [contract, square] })?.secondary).toEqual({
    label: "Pay the retainer",
    href: "https://square.link/u/abc123",
    external: true,
    pays: "with-contract",
  });
  expect(step({ status: "delivered", documents: [own("gallery"), square] })?.secondary).toEqual({
    label: "Pay the invoice",
    href: "https://square.link/u/abc123",
    external: true,
    pays: "now",
  });
});

// The page fills a button that pays by the mark on it (`pays`), never by its
// words, so a Pay with no mark would be drawn as any other.
test("client next step: every button that pays is marked so, and only the one beside a contract to sign isn't for now", () => {
  const LISTS = [[], ["contract"], ["invoice"], ["contract", "invoice"], ["gallery", "invoice"], ["gallery", "film", "invoice"], ["film"]];
  const marks = new Set<string>();
  for (const status of Object.keys(CLIENT_STATUS_CLIENT_LABEL)) {
    for (const list of LISTS) {
      for (const paid of [false, true]) {
        const documents = list.map((type) => own(type, type === "invoice" && paid ? { paidAt: "2026-11-20" } : {}));
        const shown = step({ status, documents });
        for (const button of [shown?.action, shown?.secondary]) {
          if (!button) continue;
          const what = `${status}, ${list.join(" and ") || "nothing"}${paid ? ", paid" : ""}: ${button.label}`;
          const expected = !button.label.startsWith("Pay ")
            ? undefined
            : shown?.action?.label === "Sign the contract"
              ? "with-contract"
              : "now";
          expect(button.pays, what).toBe(expected);
          if (button.pays) marks.add(`${button.label}, ${button.pays}`);
        }
      }
    }
  }
  expect([...marks].sort()).toEqual(["Pay the invoice, now", "Pay the retainer, now", "Pay the retainer, with-contract"]);
});

test("sign-in returns only to the projects list, a project page, a booking page or one of a project's files", () => {
  const id = "0f0e3c1a-1111-4222-8333-444455556666";
  const key = "0123456789abcdef";
  expect(portalReturnPath(`/portal/projects/${id}`)).toBe(`/portal/projects/${id}`);
  expect(portalReturnPath(`/portal/bookings/${id}`)).toBe(`/portal/bookings/${id}`);
  expect(portalReturnPath("/portal/dashboard")).toBe("/portal/dashboard");
  expect(portalReturnPath(`/files/${id}/${key}`)).toBe(`/files/${id}/${key}`);
  for (const bad of [
    "https://evil.example/portal/x",
    "//evil.example",
    "/portal/../admin",
    "/admin/projects",
    "/portal/x?y=1",
    "/portal",
    // Routes under /portal that aren't pages to land on.
    "/portal/logout",
    "/portal/verify",
    "/portal/projects/not-an-id",
    "/PORTAL/dashboard",
    // A booking's page only by its id, as written: no other segment, query
    // or fragment.
    "/portal/bookings/not-an-id",
    "/portal/bookings",
    `/portal/bookings/${id}/`,
    `/portal/bookings/${id}/x`,
    `/portal/bookings/${id}?tab=links`,
    `/portal/bookings/${id}#session-${id}`,
    `/PORTAL/bookings/${id}`,
    // A file only by the route's own pattern.
    `/files/${id}/${key}?download=1`,
    `/files/${id}/${key}/x`,
    `/files/${id}/${key}/`,
    `/files/${id}`,
    `/files/${id}/`,
    `/files/not-an-id/${key}`,
    `/files/${id}/${key.slice(1)}`,
    `/files/${id}/${key}0`,
    `/files/${id}/${key.toUpperCase()}`,
    `//evil.example/files/${id}/${key}`,
    `https://evil.example/files/${id}/${key}`,
    undefined,
  ]) {
    expect(portalReturnPath(bad), String(bad)).toBeUndefined();
  }
});

// A fresh wedding project for one test, with the address its client signs in
// with (and the partner or the Cc list when given, written before anything is
// sent). The wedding is months out, so its steps read as before the shoot
// whenever the suite runs.
const newProject = (adminRequest: APIRequestContext, tag: string, opts: NewProjectOptions = {}) =>
  createProject(adminRequest, `Path ${tag}`, { eventDate: shiftDay(studioToday(), { months: 7 }), ...opts });
const sentTo = (calls: FakeCall[], to: string) =>
  calls.filter((c) => c.path === "/emails" && [c.body?.to].flat().includes(to));

test("the project page: the next step, the tracker, links by kind, and the plan once proposed", async ({
  adminRequest,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "page");
  await patchProject(p.id, {
    plan_summary: "Getting ready at the inn, then the garden ceremony.",
    secondary_dates: [{ label: "Rehearsal dinner", date: "2027-06-11" }],
    locations: [{ label: "Stone Barn", address: "1 Farm Rd, Leesburg" }],
  });
  const page = await portalPage(p.email);
  await page.goto(`/portal/projects/${p.id}`);
  // A project in no booking keeps its own page.
  await expect(page).toHaveURL(new RegExp(`/portal/projects/${p.id}$`));
  // The arrow on the way back isn't read out.
  await expect(page.getByRole("main").getByRole("link", { name: "Your projects", exact: true })).toHaveAttribute("href", "/portal/dashboard");
  const next = page.getByRole("region", { name: "Your next step" });
  await expect(next.getByRole("heading", { name: "Book a discovery call" })).toBeVisible();
  await expect(page.getByText(/^Step 1 of 10: Inquiry$/)).toBeVisible();
  // Before a proposal, no plan, but the facts, other dates and places are there.
  await expect(page.getByText("Getting ready at the inn")).toHaveCount(0);
  const glance = page.getByRole("region", { name: "At a glance" });
  await expect(glance).toContainText("Rehearsal dinner: June 11, 2027");
  await expect(glance).toContainText("Stone Barn");
  // The questionnaire is there to fill in before the shoot.
  const questionnaire = page.getByRole("heading", { name: "Your planning questionnaire" });
  await expect(questionnaire).toBeVisible();

  const hold = shiftDay(studioToday(), { days: 9 });
  await patchProject(p.id, {
    status: "proposal-sent",
    hold_until: hold,
    documents: [
      { id: "pr", type: "proposal", label: "Your proposal", url: "https://links.example.com/proposal", uploadedBy: "julian" },
      { id: "tl", type: "timeline", label: "Draft timeline", url: "https://links.example.com/timeline", uploadedBy: "client" },
    ],
  });
  await page.reload();
  await expect(next).toContainText("Your proposal is ready");
  await expect(next).toContainText(`I'm holding your date until ${formatHumanDate(hold)}.`);
  await expect(next.getByRole("link", { name: "View your proposal" })).toHaveAttribute(
    "href",
    "https://links.example.com/proposal",
  );
  await expect(page.getByRole("heading", { name: "Your plan", exact: true })).toBeVisible();
  await expect(page.getByText("Getting ready at the inn, then the garden ceremony.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Your plan" })).toContainText("Date held until");
  // Links grouped by kind, each under its own heading.
  await expect(page.getByRole("heading", { name: "Proposal", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Timeline", exact: true })).toBeVisible();
  await expectFitsPhone(page);

  // Scanned with the message box's editor mounted.
  await editor(page, "Write to Julian");
  const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).disableRules(["color-contrast"]).analyze();
  expect(scan.violations).toEqual([]);

  // They said yes: with Julian's contract on, the date is being reserved, and
  // the hold has done its job.
  await patchProject(p.id, {
    documents: [
      { id: "pr", type: "proposal", label: "Your proposal", url: "https://links.example.com/proposal", uploadedBy: "julian" },
      { id: "c", type: "contract", label: "Contract", url: "https://links.example.com/contract", uploadedBy: "julian" },
    ],
  });
  await page.reload();
  await expect(next).toContainText("Sign your contract");
  await expect(page.getByText(CLIENT_STATUS_CLIENT_LABEL.booked, { exact: true })).toBeVisible();
  await expect(page.getByText("Date held until")).toHaveCount(0);

  // Booked, and the shoot came and went with nothing moving it on: the page
  // reads as after the shoot, status and tracker included.
  await patchProject(p.id, { status: "contract-signed", event_date: shiftDay(studioToday(), { days: -3 }) });
  await page.reload();
  await expect(next).toContainText("I'm editing your photos");
  await expect(page.getByText(CLIENT_STATUS_CLIENT_LABEL.shot, { exact: true })).toBeVisible();
  await expect(page.getByText(/^Step \d+ of \d+: Editing$/)).toBeVisible();
  // Nothing left to prepare: no questionnaire prompt.
  await expect(questionnaire).toHaveCount(0);
});

test("a gallery that went by email with no link on the project isn't said to come next, and a second photographer isn't told of it", async ({
  adminRequest,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "emailed gallery", { serviceType: "wedding-films" });
  await patchProject(p.id, { status: "editing", package: "Solo Hybrid" });
  const page = await portalPage(p.email);
  const next = page.getByRole("region", { name: "Your next step" });
  await page.goto(`/portal/projects/${p.id}`);
  await expect(next).toContainText("I'm editing your photos and film");

  // Its email noted as sent another way.
  const gallerySent = notedAsSent(EMAIL_TEMPLATES.find((t) => t.id === "gallery-delivery")!.name);
  await patchProject(p.id, {
    status_history: [{ status: "editing", kind: "note", note: gallerySent, changedAt: new Date().toISOString() }],
  });
  await page.reload();
  await expect(next).toContainText("Your gallery is ready");
  await expect(next).toContainText("The link is in your email. Your full film comes next.");

  const second = `e2e-path-shooter-${Date.now()}@example.com`;
  const grant = await adminRequest.post("/api/admin/collaborators", {
    data: { action: "add", projectId: p.id, email: second, sendInvite: false },
  });
  expect(grant.status()).toBe(200);
  const theirs = await portalPage(second);
  await theirs.goto(`/portal/projects/${p.id}`);
  await expect(theirs.getByText("Shared with you")).toBeVisible();
  const html = await theirs.content();
  for (const hidden of ["Your gallery is ready", "deliveriesEmailed", "Solo Hybrid"]) expect(html, hidden).not.toContain(hidden);
});

test("prompts to prepare stop once the shoot is past", async ({ adminRequest, portalPage }) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  // A lead whose date went by: no questionnaire prompt.
  const p = await newProject(adminRequest, "prompts");
  const page = await portalPage(p.email);
  await page.goto(`/portal/projects/${p.id}`);
  const questionnaire = page.getByRole("heading", { name: "Your planning questionnaire" });
  await expect(questionnaire).toBeVisible();
  await patchProject(p.id, { event_date: shiftDay(studioToday(), { days: -1 }) });
  await page.reload();
  await expect(page.getByRole("region", { name: "Your next step" })).toBeVisible();
  await expect(questionnaire).toHaveCount(0);

  // A project with no service is asked to set one up, until it's delivered.
  const { id } = await createProject(adminRequest, "Path bare", { email: p.email, serviceType: null });
  await page.goto(`/portal/projects/${id}`);
  const setUp = page.getByRole("heading", { name: "Set up your service" });
  await expect(setUp).toBeVisible();
  await patchProject(id, { status: "delivered" });
  await page.reload();
  await expect(page.getByRole("region", { name: "Your next step" })).toBeVisible();
  await expect(setUp).toHaveCount(0);
});

test("sign-in returns to the page the client was sent from, and one project opens straight away", async ({
  adminRequest,
  page,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  // Two projects, so a sign-in that lost the page would land on their list.
  const p = await newProject(adminRequest, "return");
  await createProject(adminRequest, "Path other", { email: p.email, serviceType: "engagements-couples" });

  // Sent to sign in from the project page; the link brings them back to it.
  await page.goto(`/portal/projects/${p.id}`);
  await expect(page).toHaveURL(/\/portal\?from=/);
  await page.getByLabel("Email").fill(p.email);
  await page.getByRole("button", { name: /send/i }).click();
  await expect(page.getByText(/sign-in link is on its way/)).toBeVisible();
  await page.goto(await magicLinkFor(p.email));
  await expect(page).toHaveURL(new RegExp(`/portal/projects/${p.id}$`));

  // Each request comes from its own address, so a rerun on a server still up
  // stays under the sign-in limit. The reply is the same whether or not a
  // link went out, so each step waits for a new email rather than reusing
  // the last link.
  let n = 0;
  const signInAs = async (email: string, data: Record<string, string> = {}) => {
    n += 1;
    await page.context().clearCookies();
    const before = sentTo(await fakes.calls("resend"), email).length;
    const res = await page.request.post("/api/portal/request-link", {
      data: { email, hp_company: "", ...data },
      headers: { "x-forwarded-for": `10.250.${Math.floor(Math.random() * 250)}.${n}` },
    });
    expect(res.status()).toBe(200);
    await expect.poll(async () => sentTo(await fakes.calls("resend"), email).length, { message: "a new sign-in link" }).toBe(
      before + 1,
    );
    await page.goto(await magicLinkFor(email));
  };

  // A link asked for with a project page opens it.
  await signInAs(p.email, { next: `/portal/projects/${p.id}` });
  await expect(page).toHaveURL(new RegExp(`/portal/projects/${p.id}$`));

  // With no page asked for, their list.
  await signInAs(p.email);
  await expect(page).toHaveURL(/\/portal\/dashboard$/);
  // Each project is a card with its status and its stage.
  const card = page.locator(`a[href="/portal/projects/${p.id}"]`);
  await expect(card).toContainText(CLIENT_STATUS_CLIENT_LABEL["new-inquiry"]);
  await expect(card.getByRole("img", { name: "Step 1 of 10: Inquiry" })).toBeVisible();

  // A page that isn't one of the portal's is ignored.
  await signInAs(p.email, { next: "https://evil.example/portal/x" });
  await expect(page).toHaveURL(/\/portal\/dashboard$/);

  // Someone with one project lands on it.
  const single = await newProject(adminRequest, "single");
  await signInAs(single.email);
  await expect(page).toHaveURL(new RegExp(`/portal/projects/${single.id}$`));

  // A link that ran out (an invite opened the next day) keeps its page for
  // the fresh one; a link not signed by the site keeps nothing.
  const linkFor = (secret: string) =>
    new SignJWT({ email: p.email, next: `/portal/projects/${p.id}`, purpose: "magic" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(secret));
  const landing = async (token: string) => {
    const res = await page.request.get(`/portal/verify?token=${encodeURIComponent(token)}`, { maxRedirects: 0 });
    return new URL(res.headers().location ?? "", "http://localhost");
  };
  const expired = await landing(await linkFor(AUTH_SECRET));
  expect(expired.searchParams.get("error")).toBe("invalid-link");
  expect(expired.searchParams.get("from")).toBe(`/portal/projects/${p.id}`);
  const forged = await landing(await linkFor("not-the-site-secret-0123456789abcdef"));
  expect(forged.searchParams.get("from")).toBeNull();
  // Someone already signed in goes on to that page.
  await page.goto(`/portal?error=invalid-link&from=/portal/projects/${single.id}`);
  await expect(page).toHaveURL(new RegExp(`/portal/projects/${single.id}$`));
});

test("a second photographer's invite opens the project, with a call sheet, not the client's next step, thread or writing box, and their post is refused with 404", async ({
  adminRequest,
  page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "sheet");
  await patchProject(p.id, {
    status: "scheduled",
    status_history: [{ status: "new-inquiry" }, { status: "in-conversation" }, { status: "proposal-sent" }, { status: "booked" }],
    calls: { discovery: { heldAt: "2026-10-01T15:00:00.000Z" } },
    partner_name: "Sam",
    guest_count: 1,
    locations: [{ label: "Stone Barn", address: "1 Farm Rd, Leesburg" }],
    documents: [
      { id: "tl", type: "timeline", label: "Day-of timeline", url: "https://links.example.com/timeline", uploadedBy: "julian" },
      { id: "pr", type: "proposal", label: "Proposal", url: "https://links.example.com/proposal", uploadedBy: "julian" },
      { id: "dr", type: "timeline", label: "Our draft timeline", url: "https://links.example.com/draft", uploadedBy: "client" },
    ],
  });
  const second = `e2e-path-shooter-${Date.now()}@example.com`;
  // Shared on another project too, so an invite that lost its page would land
  // on their list.
  const earlier = await newProject(adminRequest, "sheet-other");
  const shareEarlier = await adminRequest.post("/api/admin/collaborators", {
    data: { action: "add", projectId: earlier.id, email: second, sendInvite: false },
  });
  expect(shareEarlier.status()).toBe(200);
  const grant = await adminRequest.post("/api/admin/collaborators", {
    data: { action: "add", projectId: p.id, email: second, sendInvite: true },
  });
  expect(grant.status()).toBe(200);

  // The invite's sign-in link opens the shared project.
  await page.goto(await magicLinkFor(second));
  await expect(page).toHaveURL(new RegExp(`/portal/projects/${p.id}$`));
  const sheet = page.getByRole("region", { name: "Call sheet" });
  await expect(sheet).toContainText(formatHumanDate(p.eventDate));
  await expect(sheet).toContainText(`${p.name} and Sam, 1 guest`);
  await expect(sheet).toContainText("Stone Barn");
  // Julian's number to call (DAY_OF_PHONE in playwright.config.ts), with his
  // email under it, each a link.
  await expect(sheet).toContainText("Day-of contact");
  await expect(sheet).toContainText("Julian, (703) 555-0123");
  await expect(sheet.getByRole("link", { name: "(703) 555-0123" })).toHaveAttribute("href", "tel:+17035550123");
  const write = sheet.getByRole("link", { name: /@/ });
  await expect(write).toHaveAttribute("href", `mailto:${(await write.innerText()).trim()}`);
  // Nobody else's page holds the number, drawn or not: the owner's View as
  // client, and the project's page as the client reads it.
  const viewed = await adminRequest.get(`/admin/projects/${p.id}/client`);
  expect(viewed.status()).toBe(200);
  const viewAsClient = await viewed.text();
  expect(viewAsClient).toContain("Viewing as the client");
  for (const number of ["(703) 555-0123", "703-555-0123", "7035550123"]) expect(viewAsClient).not.toContain(number);
  await expect(sheet.getByRole("link", { name: "Day-of timeline" })).toHaveAttribute("href", "https://links.example.com/timeline");
  await expect(page.getByRole("region", { name: "Your next step" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Messages" })).toHaveCount(0);
  // Nothing to write in, checked by the parts drawn on the server, and a post
  // straight to the route is refused with nothing saved.
  await noRichBox(page);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
  const posted = await page.request.post("/api/portal/messages", {
    data: { projectId: p.id, bodyHtml: "<p>SHOOTER-POST-SENTINEL from the second photographer</p>" },
  });
  expect(posted.status()).toBe(404);
  expect(JSON.stringify(await readMessages(p.id, "body_text"))).not.toContain("SHOOTER-POST-SENTINEL");
  await expect(page.getByRole("heading", { name: "Planning details" })).toBeVisible();
  // The client's draft is their file, not the day's timeline.
  await expect(sheet).not.toContainText("Our draft timeline");
  await expect(page.getByRole("link", { name: "Our draft timeline" })).toBeVisible();
  // Their tracker leaves out the sales steps (the call, the proposal), here
  // and on their dashboard card.
  await expect(page.getByText(/^Step 5 of 8: Shoot$/)).toBeVisible();
  await page.goto("/portal/dashboard");
  await expect(
    page.locator(`a[href="/portal/projects/${p.id}"]`).getByRole("img", { name: "Step 5 of 8: Shoot" }),
  ).toBeVisible();

  // A service with no questionnaire has no planning answers to wait for.
  await patchProject(p.id, { service_type: null });
  await page.goto(`/portal/projects/${p.id}`);
  await expect(page.getByRole("region", { name: "Call sheet" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Planning details" })).toHaveCount(0);
  await patchProject(p.id, { service_type: "weddings" });

  // Before the booking is done, nothing tells them how it stands.
  await patchProject(p.id, { status: "booked" });
  await page.goto(`/portal/projects/${p.id}`);
  await expect(page.getByRole("region", { name: "Call sheet" })).toBeVisible();
  await expect(page.getByText("In progress", { exact: true })).toBeVisible();
  await expect(page.getByText("Reserving your date")).toHaveCount(0);
  await expect(page.getByText(/^Step \d+ of \d+:/)).toHaveCount(0);
  // Their dashboard card too.
  await page.goto("/portal/dashboard");
  const card = page.locator(`a[href="/portal/projects/${p.id}"]`);
  await expect(card).toContainText("In progress");
  await expect(card.getByRole("img")).toHaveCount(0);
  // Closed before the booking, it says so.
  await patchProject(p.id, { status: "lost" });
  await page.reload();
  await expect(card).toContainText("Closed");
});

test("a booking the questionnaire moved past stays at Reserving your date until the welcome goes out", async ({
  adminRequest,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "reserving");
  await patchProject(p.id, {
    status: "planning",
    status_history: [{ status: "new-inquiry" }, { status: "booked" }, { status: "planning" }],
    documents: [
      { id: "c", type: "contract", label: "Contract", url: "https://links.example.com/contract", uploadedBy: "julian" },
      { id: "i", type: "invoice", label: "Retainer", url: "https://links.example.com/retainer", uploadedBy: "julian" },
    ],
  });
  const page = await portalPage(p.email);
  await page.goto(`/portal/projects/${p.id}`);
  const next = page.getByRole("region", { name: "Your next step" });
  await expect(next).toContainText("Sign your contract and pay the retainer");
  await expect(page.getByText(/^Step \d+ of \d+: Reserving your date$/)).toBeVisible();
  await expect(page.getByText(CLIENT_STATUS_CLIENT_LABEL.booked, { exact: true })).toBeVisible();
  // Their dashboard card reads the same.
  await page.goto("/portal/dashboard");
  const card = page.locator(`a[href="/portal/projects/${p.id}"]`);
  await expect(card).toContainText(CLIENT_STATUS_CLIENT_LABEL.booked);
  await expect(card.getByRole("img", { name: /: Reserving your date$/ })).toBeVisible();
  await page.goto(`/portal/projects/${p.id}`);

  // The retainer came in another way and the welcome went out: booked.
  const welcome = await adminRequest.post("/api/admin/send-email", {
    data: { projectId: p.id, templateId: "booking-welcome", subject: "You're booked", body: "Hi,\n\nYou're booked.\n\nJulian" },
  });
  expect(welcome.status()).toBe(200);
  await page.reload();
  await expect(next).toContainText("Fill in your planning questionnaire");
  await expect(page.getByText(/^Step \d+ of \d+: Planning$/)).toBeVisible();
  await expect(page.getByText(CLIENT_STATUS_CLIENT_LABEL.planning, { exact: true })).toBeVisible();
});

test("View as client shows the client's page read-only, to the owner alone: the same thread, with no Formatting toolbar, Send button or box before the editor mounts", async ({
  adminRequest,
  adminPage,
  portalPage,
  page,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "preview");
  const map = "https://maps.example.com/preview-barn";
  // The couple's own page has the box: its toolbar and Send are there, which
  // proves the checks for their absence below. A post with a link shows on
  // their thread with the link's host beside its words.
  const client = await portalPage(p.email);
  const posted = await client.request.post("/api/portal/messages", {
    data: { projectId: p.id, bodyHtml: `<p>PREVIEW-POST our map: <a href="${map}">the barn</a></p>` },
  });
  expect(posted.status(), await posted.text()).toBe(200);
  const sameThread = async (view: Page) => {
    const row = opened(rowOf(view, "PREVIEW-POST"));
    await expect(row.getByRole("link", { name: "the barn", exact: true })).toHaveAttribute("href", map);
    await expect(row).toContainText("PREVIEW-POST our map: the barn (maps.example.com)");
  };
  await client.goto(`/portal/projects/${p.id}`);
  await expect(formattingToolbar(client)).toBeVisible();
  await expect(client.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await sameThread(client);

  await adminPage.goto(`/admin/projects/${p.id}`);
  await adminPage.getByRole("link", { name: "View as client" }).click();
  await expect(adminPage).toHaveURL(new RegExp(`/admin/projects/${p.id}/client$`));
  await expect(adminPage.getByText("Viewing as the client")).toBeVisible();
  await expect(adminPage.getByRole("region", { name: "Your next step" })).toContainText("Book a discovery call");
  await sameThread(adminPage);
  // Nothing to send or save from here.
  await noRichBox(adminPage);
  await expect(adminPage.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
  await expect(adminPage.getByRole("heading", { name: "Update your details" })).toHaveCount(0);
  await expect(adminPage.getByRole("heading", { name: "Upload a document" })).toHaveCount(0);
  // The questionnaire saves to the project and emails the client, so its
  // link isn't offered here, in the next step or the callout.
  await patchProject(p.id, { status: "planning" });
  await adminPage.reload();
  const next = adminPage.getByRole("region", { name: "Your next step" });
  await expect(next).toContainText("Fill in your planning questionnaire");
  await expect(next.getByRole("link")).toHaveCount(0);
  await expect(adminPage.locator('a[href^="/questionnaire/"]')).toHaveCount(0);

  // Signed out, it's the admin sign-in, which comes back here.
  await page.context().clearCookies();
  await page.goto(`/admin/projects/${p.id}/client`);
  await expect(page).toHaveURL(`/admin?from=${encodeURIComponent(`/admin/projects/${p.id}/client`)}`);
});

// A booked wedding with Julian's stored contract and timeline, a Square
// invoice, the client's stored moodboard, and an inspiration photo in the
// questionnaire answers.
async function projectWithFiles(adminRequest: APIRequestContext, tag: string) {
  const p = await newProject(adminRequest, tag);
  const files = {
    contract: uniqueFile("portal/", "contract.pdf"),
    timeline: uniqueFile("portal/", "timeline.pdf"),
    moodboard: uniqueFile("portal/", "moodboard.png"),
    upload: uniqueFile("questionnaires/weddings/", "mood.png"),
    square: `https://square.link/u/${Date.now().toString(36)}`,
  };
  await patchProject(p.id, {
    status: "booked",
    documents: [
      { id: "c", type: "contract", label: "Contract", url: files.contract, uploadedBy: "julian" },
      { id: "i", type: "invoice", label: "Retainer", url: files.square, uploadedBy: "julian" },
      { id: "tl", type: "timeline", label: "Day-of timeline", url: files.timeline, uploadedBy: "julian" },
      { id: "mb", type: "moodboard", label: "Our moodboard", url: files.moodboard, uploadedBy: "client" },
    ],
    questionnaire_snapshot: JSON.stringify({
      gettingReady: "Yes",
      inspirationFiles: JSON.stringify([{ url: files.upload, name: "mood.png", size: 1 }]),
    }),
  });
  return { ...p, ...files };
}

test("stored files open through the file route for the client and a second photographer, and the client's own uploads show by name", async ({
  adminRequest,
  portalPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await projectWithFiles(adminRequest, "files");
  const page = await portalPage(p.email);
  await page.goto(`/portal/projects/${p.id}`);
  const next = page.getByRole("region", { name: "Your next step" });
  await expect(next.getByRole("link", { name: "Sign the contract" })).toHaveAttribute("href", fileHref(p.id, p.contract));
  await expect(next.getByRole("link", { name: "Pay the retainer" })).toHaveAttribute("href", p.square);
  for (const url of [p.contract, p.timeline, p.moodboard]) {
    await expect(page.locator(`a[href="${fileHref(p.id, url)}"]`).first(), url).toBeVisible();
  }
  await expect(page.locator(`a[href="${p.square}"]`).first()).toBeVisible();
  await expect(page.locator('a[href*="blob.vercel-storage.com"]')).toHaveCount(0);
  // The upload in their answers is named, not linked: anyone can submit
  // answers matched to a client's email.
  await page.locator("summary").filter({ hasText: "Your answers" }).click();
  await expect(page.getByText("mood.png", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "mood.png" })).toHaveCount(0);

  // A second photographer: the call sheet's timeline, the moodboard and the
  // inspiration upload they shoot from, each through the route.
  const second = `e2e-path-files-${Date.now()}@example.com`;
  const grant = await adminRequest.post("/api/admin/collaborators", {
    data: { action: "add", projectId: p.id, email: second, sendInvite: false },
  });
  expect(grant.status()).toBe(200);
  await portalPage(second);
  await page.goto(`/portal/projects/${p.id}`);
  const sheet = page.getByRole("region", { name: "Call sheet" });
  await expect(sheet.getByRole("link", { name: "Day-of timeline" })).toHaveAttribute("href", fileHref(p.id, p.timeline));
  await expect(page.getByRole("link", { name: /Our moodboard/ })).toHaveAttribute("href", fileHref(p.id, p.moodboard));
  await expect(page.getByRole("link", { name: "mood.png" })).toHaveAttribute("href", fileHref(p.id, p.upload));
  await expect(page.locator('a[href*="blob.vercel-storage.com"]')).toHaveCount(0);
});

test("View as client links stored files through the file route, and names the client's uploads", async ({
  adminRequest,
  adminPage,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await projectWithFiles(adminRequest, "preview files");
  await adminPage.goto(`/admin/projects/${p.id}/client`);
  await expect(adminPage.getByText("Viewing as the client")).toBeVisible();
  for (const url of [p.contract, p.timeline, p.moodboard]) {
    await expect(adminPage.locator(`a[href="${fileHref(p.id, url)}"]`).first(), url).toBeVisible();
  }
  await expect(adminPage.locator('a[href*="blob.vercel-storage.com"]')).toHaveCount(0);
  await adminPage.locator("summary").filter({ hasText: "Your answers" }).click();
  await expect(adminPage.getByText("mood.png", { exact: true })).toBeVisible();
  await expect(adminPage.getByRole("link", { name: "mood.png" })).toHaveCount(0);
});

test("the owner is emailed when a client starts a project or uploads a file", async ({
  adminRequest,
  portalRequest,
  fakes,
}) => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");
  const p = await newProject(adminRequest, "alerts");
  const client = await portalRequest(p.email);

  const started = await client.post("/api/portal/create-project", {
    data: { serviceType: "engagements-couples", force: true },
  });
  expect(started.status()).toBe(200);
  const { id: newId } = await started.json();
  const startAlert = sentTo(await fakes.calls("resend"), OWNER).at(-1);
  expect(startAlert?.body?.subject).toBe(`New project in the portal: ${p.email}`);
  expect(String(startAlert?.body?.text)).toContain(`/admin/projects/${newId}`);
  expect(String(startAlert?.body?.text)).toContain(
    `started a project in the client portal for ${serviceTitle("engagements-couples")}.`,
  );
  // With no service picked, it says so.
  const bare = await client.post("/api/portal/create-project", { data: { force: true } });
  expect(bare.status()).toBe(200);
  expect(String(sentTo(await fakes.calls("resend"), OWNER).at(-1)?.body?.text)).toContain(
    "started a project in the client portal, with no service picked yet.",
  );

  const attached = await client.post("/api/portal/attach-document", {
    data: {
      projectId: p.id,
      url: uniqueFile(projectUploadFolder(p.id), "floor-plan.pdf"),
      label: "Floor plan.pdf",
      type: "other",
    },
  });
  expect(attached.status()).toBe(200);
  const fileAlert = sentTo(await fakes.calls("resend"), OWNER).at(-1);
  expect(fileAlert?.body?.subject).toMatch(/^New file on .+: Floor plan\.pdf$/);
  expect(String(fileAlert?.body?.text)).toContain(`/admin/projects/${p.id}?tab=links`);
  const { documents } = (await readProject(p.id, "documents")) as { documents: { label: string }[] };
  expect(documents.find((d) => d.label === "Floor plan.pdf")).toMatchObject({ uploadedBy: "client", uploadedAs: "client" });

  const edited = await client.post("/api/portal/update", { data: { projectId: p.id, phone: "(703) 555-0100" } });
  expect(edited.status()).toBe(200);
  const editAlert = sentTo(await fakes.calls("resend"), OWNER).at(-1);
  expect(editAlert?.body?.subject).toBe(`Client updated their details: ${p.name}`);
  expect(String(editAlert?.body?.text)).toContain(`/admin/projects/${p.id}?tab=details`);
  // It says what changed, field by field.
  expect(String(editAlert?.body?.text)).toContain("Phone: none → (703) 555-0100");
  // Saving again without a change emails no one.
  const before = sentTo(await fakes.calls("resend"), OWNER).length;
  const again = await client.post("/api/portal/update", { data: { projectId: p.id, phone: "(703) 555-0100" } });
  expect(again.status()).toBe(200);
  expect(sentTo(await fakes.calls("resend"), OWNER)).toHaveLength(before);
});

test("the questionnaire's thank-you page leads back to the project the answers went to", async ({ page }) => {
  const project = "0f0e3c1a-1111-4222-8333-444455556666";
  const params = new URLSearchParams({
    project,
    fullName: "E2E Path",
    email: "e2e-path-thanks@example.com",
    phone: "(703) 555-7777",
    bookingStatus: "I'm already booked, let's plan",
    package: "Still deciding",
  });
  // The answers aren't the point here, so the send is answered in the
  // browser: once landing on the project the link named, once elsewhere (an
  // email other than the project's).
  for (const [attachedToProject, name, href] of [
    [true, /Back to your project/, `/portal/projects/${project}`],
    [false, /Open your portal/, "/portal"],
  ] as const) {
    await page.unroute("**/api/questionnaire");
    await page.route("**/api/questionnaire", (route) => route.fulfill({ json: { ok: true, attachedToProject } }));
    await page.goto(`/questionnaire/maternity?${params.toString()}`);
    await advanceToLastSection(page);
    await satisfyVisible(page);
    await page.getByRole("button", { name: "Submit questionnaire" }).click();
    await expect(page.getByRole("link", { name })).toHaveAttribute("href", href);
  }
});

// The partner saved on a project reads and writes on it as the client does,
// in their own role there: never as a second photographer, with no phone of
// the client's to edit, and named as themselves on the thread and to the
// owner. Mail from someone on the Cc list shows in the couple's portal only
// when the couple was on it. Every partner and Cc address is stamped per run.
test.describe("the partner and the Cc list in the portal", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("the partner signed in reads the couple's project as the client does, never as shared with them", async ({
    adminRequest,
    portalPage,
  }) => {
    const partner = stampedAddress("path partner");
    const p = await newProject(adminRequest, "partner view", { partner: { email: partner, name: "Sam Lane" } });
    // Answers on file, so the questionnaire box shows.
    await patchProject(p.id, { questionnaire_snapshot: "{}" });
    const page = await portalPage(partner);
    await page.goto("/portal/dashboard");
    await expect(page.locator(`a[href="/portal/projects/${p.id}"]`)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Shared with you" })).toHaveCount(0);

    await page.goto(`/portal/projects/${p.id}`);
    await expect(page.getByRole("region", { name: "Your next step" })).toContainText("Book a discovery call");
    await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeVisible();
    // The box to write to Julian, with its toolbar and Send, and its editor mounted.
    await expect(formattingToolbar(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await editor(page, "Write to Julian");
    await expect(page.getByRole("region", { name: "Call sheet" })).toHaveCount(0);
    await expect(page.getByText("Shared with you")).toHaveCount(0);
    // Read from the partner's side: their partner is the client, and the
    // questionnaire carries the project's details, not theirs.
    const glance = page.getByRole("region", { name: "At a glance" });
    await expect(glance).toContainText(p.name);
    await expect(glance).not.toContainText("Sam Lane");
    await expect(page.getByText("The project’s details carry over", { exact: false })).toBeVisible();
    await expect(page.getByText("Your details here carry over", { exact: false })).toHaveCount(0);
    const scan = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).disableRules(["color-contrast"]).analyze();
    expect(scan.violations).toEqual([]);
  });

  test("a partner who is also a client sees their own projects first, each opens in its own role, and grouping them into one booking is refused", async ({
    adminRequest,
    portalPage,
  }) => {
    const partner = stampedAddress("path own partner");
    // Their own wedding first, so the couple's is the newer of the two.
    const own = await newProject(adminRequest, "own wedding", { email: partner });
    const couple = await newProject(adminRequest, "couple wedding", { partner: { email: partner, name: "Sam Lane" } });
    const page = await portalPage(partner);
    await page.goto("/portal/dashboard");
    await expect(page.locator(`a[href="/portal/projects/${couple.id}"]`)).toBeVisible();
    const order = await page
      .locator('a[href^="/portal/projects/"]')
      .evaluateAll((links) => links.map((a) => a.getAttribute("href") ?? ""));
    const ownAt = order.indexOf(`/portal/projects/${own.id}`);
    expect(ownAt).toBeGreaterThanOrEqual(0);
    expect(ownAt).toBeLessThan(order.indexOf(`/portal/projects/${couple.id}`));

    // Their own project reads as the client's: their phone, their partner's name.
    await page.goto(`/portal/projects/${own.id}`);
    const yours = page.getByRole("region", { name: "Update your details" });
    await expect(yours.getByLabel("Phone")).toBeVisible();
    await expect(yours.getByLabel("Partner name")).toBeVisible();
    // The couple's reads as the partner's.
    await page.goto(`/portal/projects/${couple.id}`);
    const theirs = page.getByRole("region", { name: "Update the project’s details" });
    await expect(theirs.getByLabel("Your name")).toHaveValue("Sam Lane");
    await expect(theirs.getByLabel("Phone")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Update your details" })).toHaveCount(0);

    // The two have different people on them: the grouping panel offers both
    // open leads, says why they can't share a booking, and groups nothing.
    await page.goto("/portal/dashboard");
    const boxes = page.getByRole("checkbox");
    await expect(boxes).toHaveCount(2);
    const groupThem = page.getByRole("button", { name: "Group them", exact: true });
    await expect(async () => {
      for (const box of await boxes.all()) await box.check();
      await page.getByLabel("Booking name").fill("Both weddings");
      await expect(groupThem).toBeEnabled({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await groupThem.click();
    await expect(
      page.getByText(
        "These projects have different people on them, so they can't be grouped here. Write to me and I'll sort it out.",
      ),
    ).toBeVisible();
    await expect(page.getByText("Grouped into Both weddings.", { exact: true })).toHaveCount(0);
    expect((await readProject(own.id, "bundle_id")).bundle_id).toBeNull();
    expect((await readProject(couple.id, "bundle_id")).bundle_id).toBeNull();
  });

  test("a file the partner uploads is announced to the owner as the partner's", async ({ adminRequest, portalRequest, fakes }) => {
    const partner = stampedAddress("path upload partner");
    const p = await newProject(adminRequest, "partner upload", { partner: { email: partner, name: "Sam Lane" } });
    const asPartner = await portalRequest(partner);
    const attached = await asPartner.post("/api/portal/attach-document", {
      data: { projectId: p.id, url: uniqueFile(projectUploadFolder(p.id), "seating.pdf"), label: "Seating.pdf", type: "other" },
    });
    expect(attached.status()).toBe(200);
    const alert = sentTo(await fakes.calls("resend"), OWNER).at(-1);
    expect(alert?.body?.subject).toMatch(/^New file on .+: Seating\.pdf$/);
    expect(String(alert?.body?.text)).toContain("The partner uploaded a file");
    expect(String(alert?.body?.text)).toContain(`${partner} (partner) added "Seating.pdf"`);
    expect(String(alert?.body?.text)).not.toContain("A client uploaded a file");
    // The entry names the partner as its uploader, and stays the couple's.
    const { documents } = (await readProject(p.id, "documents")) as { documents: { label: string }[] };
    expect(documents.find((d) => d.label === "Seating.pdf")).toMatchObject({ uploadedBy: "client", uploadedAs: "partner" });
  });

  test("the partner's details form: no phone, their own name, the guest count and the project name, and the owner's notice names them", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const partner = stampedAddress("path edit partner");
    const p = await newProject(adminRequest, "partner edit", { partner: { email: partner, name: "Sam Lane" } });
    await patchProject(p.id, { phone: "(703) 555-0142" });
    const page = await portalPage(partner);
    await page.goto(`/portal/projects/${p.id}`);
    const details = page.getByRole("region", { name: "Update the project’s details" });
    await expect(details).toContainText("I’ll see any changes you make here.");
    await expect(details.getByLabel("Phone")).toHaveCount(0);
    await details.getByLabel("Your name").fill("Sam Rivera");
    await details.getByLabel("Guest count").fill("120");
    await details.getByLabel(/^Project name/).fill("Avery and Sam's wedding");
    await details.getByRole("button", { name: "Save changes" }).click();
    await expect(details.getByText("Saved. Thank you!")).toBeVisible();
    expect(await readProject(p.id, "phone, partner_name, guest_count, project_name")).toEqual({
      phone: "(703) 555-0142",
      partner_name: "Sam Rivera",
      guest_count: 120,
      project_name: "Avery and Sam's wedding",
    });

    const notice = sentTo(await fakes.calls("resend"), OWNER).at(-1);
    expect(notice?.body?.subject).toBe("Partner updated the details: Sam Rivera");
    const text = String(notice?.body?.text);
    expect(text).toContain(
      `Sam Rivera (partner) updated the details on ${autoProjectName({ clientName: p.name, serviceType: "weddings", eventDate: p.eventDate })} in the client portal:`,
    );
    expect(text).toContain("Partner's name: Sam Lane → Sam Rivera");
    expect(text).toContain("Guest count: none → 120");
    expect(text).toContain("Project name: none → Avery and Sam's wedding");
    expect(text).not.toMatch(/^Phone:/m);
    expect(text).not.toContain("555-0142");
  });

  test("a partner's save that posts a phone with a guest count saves the guest count, keeps the client's phone, and the notice lists only the guest count", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const partner = stampedAddress("path phone partner");
    const p = await newProject(adminRequest, "partner phone", { partner: { email: partner, name: "Sam Lane" } });
    await patchProject(p.id, { phone: "(703) 555-0142" });
    const sam = await portalRequest(partner);
    const res = await sam.post("/api/portal/update", {
      data: { projectId: p.id, phone: "(703) 555-0199", guestCount: 80 },
    });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await readProject(p.id, "phone, guest_count")).toEqual({ phone: "(703) 555-0142", guest_count: 80 });

    const notices = sentTo(await fakes.calls("resend"), OWNER);
    const text = String(notices.at(-1)?.body?.text);
    expect(notices.at(-1)?.body?.subject).toBe("Partner updated the details: Sam Lane");
    expect(text).toContain("Sam Lane (partner) updated the details on");
    expect(text).toContain("Guest count: none → 80");
    expect(text).not.toMatch(/^Phone:/m);
    expect(text).not.toContain("555-0199");

    // A phone alone from the partner writes nothing and emails no one.
    const alone = await sam.post("/api/portal/update", { data: { projectId: p.id, phone: "(703) 555-0111" } });
    expect(alone.status()).toBe(200);
    expect((await readProject(p.id, "phone")).phone).toBe("(703) 555-0142");
    expect(sentTo(await fakes.calls("resend"), OWNER)).toHaveLength(notices.length);
  });

  test("the note assistant writes as whoever reads: for the partner their own name, with the client as their partner", async ({
    adminRequest,
    portalPage,
  }) => {
    const partner = stampedAddress("path assist partner");
    const p = await newProject(adminRequest, "assist", { partner: { email: partner, name: "Sam Lane" } });
    await patchProject(p.id, { client_name: "Avery Lane" });
    type Asked = {
      kind?: string;
      context?: { clientName?: string; details?: { label: string; value: string }[] };
    };
    // The draft request as the page sends it; the answer is made up here,
    // since only what was asked matters.
    const askedAs = async (email: string): Promise<Asked> => {
      const page = await portalPage(email);
      await page.route("**/api/assist/draft", (route) => route.fulfill({ json: { draft: "A draft from the stand-in." } }));
      await page.goto(`/portal/projects/${p.id}`);
      const messages = page.getByRole("region", { name: "Messages", exact: true });
      await messages.getByRole("button", { name: "Help me write this" }).click();
      const asked = page.waitForRequest((r) => r.url().endsWith("/api/assist/draft") && r.method() === "POST");
      await messages.getByRole("button", { name: "Draft this" }).click();
      const body = (await asked).postDataJSON() as Asked;
      await page.unroute("**/api/assist/draft");
      return body;
    };

    const sam = await askedAs(partner);
    expect(sam.kind).toBe("portal-note");
    expect(sam.context?.clientName).toBe("Sam Lane");
    expect(sam.context?.details).toContainEqual({ label: "Partner name", value: "Avery Lane" });
    // The client's own request, for contrast.
    const avery = await askedAs(p.email);
    expect(avery.context?.clientName).toBe("Avery Lane");
    expect(avery.context?.details).toContainEqual({ label: "Partner name", value: "Sam Lane" });
  });

  test("the couple's thread: 'You' on the reader's own rows and in the To line, the other of the couple by first name, and the partner's post is theirs to the owner", async ({
    adminRequest,
    portalPage,
    adminPage,
    fakes,
  }) => {
    const partner = stampedAddress("path thread partner");
    const planner = stampedAddress("path thread planner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
      cc: [planner],
    });
    // The client writes first.
    let page = await portalPage(p.email);
    const fromAvery = await page.request.post("/api/portal/messages", {
      data: { projectId: p.id, body: "Avery here, from the portal." },
    });
    expect(fromAvery.status()).toBe(200);

    // The partner reads the thread as theirs, and writes on it.
    page = await portalPage(partner);
    await page.goto(`/portal/projects/${p.id}`);
    const opening = rowOf(page, "Looking forward to it.");
    await expect(opening.getByText("Julian", { exact: true })).toBeVisible();
    await expect(opening).toContainText(`To: Avery, You · Cc: ${planner}`);
    await expect(rowOf(page, "Avery here, from the portal.").getByText("Avery", { exact: true })).toBeVisible();
    await writeRich(await editor(page, "Write to Julian"), "Sam here: can we start at four?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Sent. I'll see it in my email too." })).toBeVisible();
    await expect(rowOf(page, "Sam here: can we start at four?").getByText("You", { exact: true })).toBeVisible();

    // Filed under the partner's own address, its text as typed beside its
    // HTML, and the owner's alert names them.
    const post = (await readMessages(p.id, "kind, from_addr, body_text, body_html")).find(
      (r) => r.body_text === "Sam here: can we start at four?",
    );
    expect(post).toMatchObject({ kind: "portal", from_addr: partner, body_html: "<p>Sam here: can we start at four?</p>" });
    const alert = sentTo(await fakes.calls("resend"), OWNER).at(-1);
    expect(alert?.body?.from).toBe(`"Sam Lane via the site" <${ALERTS}>`);
    expect(String(alert?.body?.text).split("\n")[0]).toBe("Sam Lane wrote in the portal on Avery Lane:");
    expect(alert?.body?.reply_to).toBe(p.replyAddress);

    // The client, and the owner's View as client, read it as Sam's.
    const asTheClient = async (view: Page) => {
      await expect(rowOf(view, "Looking forward to it.")).toContainText(`To: You, Sam · Cc: ${planner}`);
      const sams = rowOf(view, "Sam here: can we start at four?");
      await expect(sams.getByText("Sam", { exact: true })).toBeVisible();
      await expect(sams.getByText("You", { exact: true })).toHaveCount(0);
      await expect(rowOf(view, "Avery here, from the portal.").getByText("You", { exact: true })).toBeVisible();
    };
    page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    await asTheClient(page);
    await adminPage.goto(`/admin/projects/${p.id}/client`);
    await expect(adminPage.getByText("Viewing as the client")).toBeVisible();
    await asTheClient(adminPage);
  });

  test("the client's answer to the note about a new partner shows in the client's portal, never the partner's", async ({
    adminRequest,
    portalPage,
    fakes,
  }) => {
    const partner = stampedAddress("path notice partner");
    const p = await startThread(adminRequest, fakes, {
      clientName: "Avery Lane",
      partner: { email: partner, name: "Sam Lane" },
    });
    // The client's notice about the partner, as the site records one.
    const notice = freshMessageId("notice");
    const subject = `I added ${partner} to your wedding`;
    await addMessage(p.id, {
      direction: "out",
      kind: "update",
      status: "delivered",
      subject,
      body: `Hi Avery, I added ${partner} to your wedding as your partner.`,
      toAddr: p.email,
      messageId: notice,
    });
    await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      subject: `Re: ${subject}`,
      headers: { "In-Reply-To": notice },
      text: "Yes, that's Sam. Thank you!",
      authentication: VERIFIED,
    });
    // Later mail from the client about something else.
    await receive(adminRequest, fakes, p, {
      from: `Avery Lane <${p.email}>`,
      text: "See you on Saturday.",
      authentication: VERIFIED,
    });
    expect(await readMessages(p.id, "body_text, status")).toEqual(
      expect.arrayContaining([
        { body_text: "Yes, that's Sam. Thank you!", status: "received" },
        { body_text: "See you on Saturday.", status: "received" },
      ]),
    );

    let page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    await expect(rowOf(page, "Yes, that's Sam. Thank you!")).toBeVisible();
    await expect(rowOf(page, "See you on Saturday.")).toBeVisible();
    page = await portalPage(partner);
    await page.goto(`/portal/projects/${p.id}`);
    await expect(rowOf(page, "See you on Saturday.")).toBeVisible();
    await expect(rowOf(page, "Yes, that's Sam. Thank you!")).toHaveCount(0);
  });

  test("a Cc person's verified reply with the client copied shows in the client's portal and View as client, by address; one to the studio alone doesn't", async ({
    adminRequest,
    portalPage,
    adminPage,
    fakes,
  }) => {
    const planner = stampedAddress("path cc planner");
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane", cc: [planner] });
    await receive(adminRequest, fakes, p, {
      from: planner,
      cc: [p.email],
      text: "Planner here: the venue confirmed four o'clock.",
      authentication: VERIFIED,
    });
    await receive(adminRequest, fakes, p, {
      from: planner,
      text: "Just between us, Julian: the timeline is tight.",
      authentication: VERIFIED,
    });
    expect(await readMessages(p.id, "body_text, status")).toEqual(
      expect.arrayContaining([
        { body_text: "Planner here: the venue confirmed four o'clock.", status: "received" },
        { body_text: "Just between us, Julian: the timeline is tight.", status: "received" },
      ]),
    );

    const asTheClient = async (view: Page) => {
      const copied = rowOf(view, "Planner here: the venue confirmed four o'clock.");
      await expect(copied.getByText(planner, { exact: true })).toBeVisible();
      await expect(rowOf(view, "Just between us, Julian")).toHaveCount(0);
    };
    const page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    await asTheClient(page);
    await adminPage.goto(`/admin/projects/${p.id}/client`);
    await expect(adminPage.getByText("Viewing as the client")).toBeVisible();
    await asTheClient(adminPage);
  });

  test("a partner taken off loses the project at their next request, and their posts stay on the owner's thread alone, by address", async ({
    adminRequest,
    portalRequest,
    portalPage,
    adminPage,
    fakes,
  }) => {
    const partner = stampedAddress("path removed partner");
    const p = await newProject(adminRequest, "removed", { partner: { email: partner, name: "Sam Lane" } });
    await patchProject(p.id, { client_name: "Avery Lane" });
    const sam = await portalRequest(partner);
    const posted = await sam.post("/api/portal/messages", { data: { projectId: p.id, body: "Sam's note from the portal." } });
    expect(posted.status()).toBe(200);
    // A second inquiry from the partner's address, as the inquiry form files one.
    await addMessage(p.id, {
      direction: "in",
      kind: "inquiry",
      fromAddr: partner,
      subject: "New inquiry: Weddings",
      body: "Sam's second inquiry.",
    });
    const page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    for (const text of ["Sam's note from the portal.", "Sam's second inquiry."]) {
      await expect(rowOf(page, text).getByText("Sam", { exact: true })).toBeVisible();
    }

    const toClient = sentTo(await fakes.calls("resend"), p.email).length;
    const removed = await adminRequest.post("/api/admin/people", {
      data: { projectId: p.id, action: "remove-partner", email: partner, key: crypto.randomUUID() },
    });
    expect(removed.status(), await removed.text()).toBe(200);
    expect((await readProject(p.id, "partner_email")).partner_email).toBeNull();
    expect(sentTo(await fakes.calls("resend"), p.email)).toHaveLength(toClient);

    // The same session, at its next request: no project to open, post on or
    // edit, and no new project to start.
    const gone = await sam.get(`/portal/projects/${p.id}`);
    expect(gone.status()).toBe(404);
    expect(await gone.text()).toContain("That page isn’t on your account.");
    const late = await sam.post("/api/portal/messages", { data: { projectId: p.id, body: "Still here?" } });
    expect(late.status()).toBe(404);
    const edit = await sam.post("/api/portal/update", { data: { projectId: p.id, guestCount: 9 } });
    expect(edit.status()).toBe(404);
    expect((await readProject(p.id, "guest_count")).guest_count).toBeNull();
    const started = await sam.post("/api/portal/create-project", { data: { serviceType: "newborn", force: true } });
    expect(started.status()).toBe(401);
    expect(await started.json()).toEqual({ error: "Not signed in." });
    expect((await readMessages(p.id, "body_text")).map((r) => r.body_text)).not.toContain("Still here?");

    // The client's portal no longer shows them; the owner's thread keeps
    // them, named by address and marked as not shown.
    await page.reload();
    await expect(rowOf(page, "Sam's note from the portal.")).toHaveCount(0);
    await expect(rowOf(page, "Sam's second inquiry.")).toHaveCount(0);
    await adminPage.goto(`/admin/projects/${p.id}?tab=messages`);
    for (const text of ["Sam's note from the portal.", "Sam's second inquiry."]) {
      const row = rowOf(adminPage, text);
      await expect(row).toContainText(partner);
      await expect(row).toContainText("Not shown to the client");
      await expect(row).not.toContainText("(partner)");
    }
  });

  test("a partner starting a project for a service the couple has is told it's the couple's, and can still start their own", async ({
    adminRequest,
    portalPage,
  }) => {
    const partner = stampedAddress("path dup partner");
    const p = await newProject(adminRequest, "dup", { partner: { email: partner, name: "Sam Lane" } });
    await patchProject(p.id, { client_name: "Avery Lane" });
    const page = await portalPage(partner);
    const asked = await page.request.post("/api/portal/create-project", { data: { serviceType: "weddings" } });
    expect(asked.status()).toBe(200);
    expect((await asked.json()).duplicate).toEqual({
      id: p.id,
      clientName: "Avery Lane",
      serviceType: "weddings",
      as: "partner",
      clientFirst: "Avery",
    });

    await page.goto("/portal/dashboard");
    await page.getByRole("button", { name: "+ Start a new project" }).click();
    // A service the site hides isn't offered here, and is in the hub
    // (control-lines.spec.ts).
    await expect(page.getByLabel("What are you thinking?").locator("option", { hasText: "Modeling" })).toHaveCount(0);
    await page.getByLabel("What are you thinking?").selectOption("weddings");
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByText("You already have a Weddings project with Avery.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open it" })).toHaveAttribute("href", `/portal/projects/${p.id}`);
    await page.getByRole("button", { name: "Start another anyway" }).click();
    await page.waitForURL((url) => /^\/portal\/projects\/[0-9a-f-]{36}$/.test(url.pathname) && !url.pathname.endsWith(p.id));
    const own = new URL(page.url()).pathname.split("/").pop()!;
    // Theirs, as its client.
    expect(await readProject(own, "email, partner_email, service_type")).toEqual({
      email: partner,
      partner_email: null,
      service_type: "weddings",
    });
    await expect(page.getByRole("heading", { name: "Update your details" })).toBeVisible();
    // Their own now comes first.
    const again = await page.request.post("/api/portal/create-project", { data: { serviceType: "weddings" } });
    expect((await again.json()).duplicate).toMatchObject({ id: own, as: "client" });
  });
});

// The couple's box on their project page and the route it posts to
// (/api/portal/messages): the editor's HTML, cleaned on the server with the
// portal's limits and its text derived there. A refusal answers with nothing
// recorded or forwarded. A post of text alone (a page open since before the
// box took formatting) is kept as it always was. Each post comes from an
// address of its own, so the route's limit of ten in ten minutes never
// refuses one of the many a test sends.
test.describe("the portal's message box", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  let ipSeq = 0;
  const post = (client: APIRequestContext, data: Record<string, unknown>) =>
    client.post("/api/portal/messages", {
      data,
      headers: { "x-forwarded-for": `10.247.${Math.floor(Math.random() * 250)}.${(++ipSeq % 250) + 1}` },
    });

  // Each post refused as expected, and none of them recorded or alerted.
  async function expectRefused(
    client: APIRequestContext,
    fakes: { calls: (p: "resend") => Promise<FakeCall[]> },
    projectId: string,
    cases: { data: Record<string, unknown>; status: number; error?: string }[],
  ) {
    const alerts = sentTo(await fakes.calls("resend"), OWNER).length;
    for (const { data, status, error } of cases) {
      const res = await post(client, { projectId, ...data });
      const shown = JSON.stringify(data).slice(0, 120);
      expect(res.status(), shown).toBe(status);
      if (error) expect((await res.json()).error, shown).toBe(error);
    }
    expect(await readMessages(projectId, "id")).toEqual([]);
    expect(sentTo(await fakes.calls("resend"), OWNER)).toHaveLength(alerts);
  }

  test("an empty post, spaces or an empty list item, is refused with 'Write a message first.', even beside an empty body, and an empty body alone answers 400 as before", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "box empty");
    const client = await portalRequest(p.email);
    const empty = "Write a message first.";
    await expectRefused(client, fakes, p.id, [
      { data: { bodyHtml: "" }, status: 422, error: empty },
      { data: { bodyHtml: "<p> </p>" }, status: 422, error: empty },
      { data: { bodyHtml: "<ul><li></li></ul>" }, status: 422, error: empty },
      { data: { bodyHtml: "<p> </p>", body: "" }, status: 422, error: empty },
      { data: { body: "" }, status: 400, error: empty },
      { data: { body: "   " }, status: 400, error: empty },
    ]);
  });

  test("a javascript:, data: or relative link posted straight to the route is refused with 422 naming its words, and nothing is saved", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "box bad link");
    const client = await portalRequest(p.email);
    await expectRefused(
      client,
      fakes,
      p.id,
      [
        ["javascript:alert(1)", "the map"],
        ["data:text/html,hi", "the file"],
        ["/admin", "the admin page"],
      ].map(([href, words]) => ({
        data: { bodyHtml: `<p>See <a href="${href}">${words}</a> please.</p>` },
        status: 422,
        error: `This link can't go out: ${words}. Use a web address, an email address or a phone number.`,
      })),
    );
  });

  test("text over 5,000 characters, links included, is refused naming the limit, HTML over its own limit with the formatting message, and a body alone over 5,000 answers 400 as before, never cut", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "box too long");
    const client = await portalRequest(p.email);
    const tooLong = "That's too long to send: keep it under 5,000 characters, links included.";
    await expectRefused(client, fakes, p.id, [
      { data: { bodyHtml: `<p>${"a".repeat(5001)}</p>` }, status: 422, error: tooLong },
      // Under 5,000 as words, over it once the link's address is counted.
      {
        data: { bodyHtml: `<p>${"a".repeat(4950)} <a href="https://maps.example.com/${"x".repeat(60)}">map</a></p>` },
        status: 422,
        error: tooLong,
      },
      {
        data: { bodyHtml: `<p>${"<strong>a</strong> ".repeat(1500)}</p>` },
        status: 422,
        error: "That has too much formatting to send. Shorten it or take some formatting out.",
      },
      { data: { body: "a".repeat(5001) }, status: 400, error: "Write a message first." },
    ]);
  });

  test("a malformed post (no message, a wrong type, HTML past its raw cap) answers 400, one past 256 KB answers 413, and neither leaves a row or an alert", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "box malformed");
    const client = await portalRequest(p.email);
    await expectRefused(client, fakes, p.id, [
      { data: {}, status: 400 },
      { data: { bodyHtml: 42 }, status: 400 },
      { data: { bodyHtml: ["<p>Hi</p>"] }, status: 400 },
      { data: { bodyHtml: `<p>${"a".repeat(40_001)}</p>` }, status: 400 },
      { data: { bodyHtml: `<p>${"a".repeat(300_000)}</p>` }, status: 413 },
    ]);
  });

  test("beside the HTML a body is ignored, empty or over its limit: the HTML decides", async ({ adminRequest, portalRequest }) => {
    const p = await newProject(adminRequest, "box both");
    const client = await portalRequest(p.email);
    for (const [words, body] of [
      ["BESIDE-EMPTY from the editor.", ""],
      ["BESIDE-LONG from the editor.", "x".repeat(6000)],
    ]) {
      const res = await post(client, { projectId: p.id, bodyHtml: `<p>${words}</p>`, body });
      expect(res.status(), await res.text()).toBe(200);
    }
    const rows = await readMessages(p.id, "kind, body_text, body_html");
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        { kind: "portal", body_text: "BESIDE-EMPTY from the editor.", body_html: "<p>BESIDE-EMPTY from the editor.</p>" },
        { kind: "portal", body_text: "BESIDE-LONG from the editor.", body_html: "<p>BESIDE-LONG from the editor.</p>" },
      ]),
    );
  });

  test("a post of a body alone is kept as text, trimmed, as before, and one with the honeypot filled is refused as before", async ({
    adminRequest,
    portalRequest,
    fakes,
  }) => {
    const p = await newProject(adminRequest, "box text");
    const client = await portalRequest(p.email);
    const res = await post(client, { projectId: p.id, body: "  BODY-ONLY an older page's post.  " });
    expect(res.status(), await res.text()).toBe(200);
    expect(await readMessages(p.id, "kind, body_text, body_html")).toEqual([
      { kind: "portal", body_text: "BODY-ONLY an older page's post.", body_html: null },
    ]);
    expect(String(sentTo(await fakes.calls("resend"), OWNER).at(-1)?.body?.text)).toContain("BODY-ONLY an older page's post.");

    const alerts = sentTo(await fakes.calls("resend"), OWNER).length;
    for (const data of [{ body: "HONEYPOT-SENTINEL" }, { bodyHtml: "<p>HONEYPOT-SENTINEL</p>" }]) {
      const refused = await post(client, { projectId: p.id, ...data, hp_company: "Acme" });
      expect(refused.status(), JSON.stringify(data)).toBe(400);
    }
    expect(JSON.stringify(await readMessages(p.id, "body_text"))).not.toContain("HONEYPOT-SENTINEL");
    expect(sentTo(await fakes.calls("resend"), OWNER)).toHaveLength(alerts);
  });

  test("a formatted post with a link keeps its cleaned HTML and the text derived from it, trimmed, and the thread and the owner's alert show the link's host", async ({
    adminRequest,
    portalRequest,
    portalPage,
    adminPage,
    fakes,
  }) => {
    const p = await startThread(adminRequest, fakes, { clientName: "Avery Lane" });
    const map = "https://maps.example.com/stone-barn";
    const client = await portalRequest(p.email);
    const res = await post(client, {
      projectId: p.id,
      bodyHtml: `  <p></p><p>  Our <strong>venue</strong> map is <a href="${map}" target="_blank" rel="noopener noreferrer" class="link">here</a>.  </p><p><br></p><script>alert(1)</script>  `,
    });
    expect(res.status(), await res.text()).toBe(200);
    expect((await readMessages(p.id, "kind, body_text, body_html")).filter((r) => r.kind === "portal")).toEqual([
      {
        kind: "portal",
        body_text: `Our venue map is here (${map}).`,
        body_html: `<p>Our <strong>venue</strong> map is <a href="${map}">here</a>.</p>`,
      },
    ]);

    // The owner's alert: its text part carries the text as stored, and its
    // HTML the link by its words with its host beside them.
    const alert = sentTo(await fakes.calls("resend"), OWNER).at(-1);
    expect(String(alert?.body?.text)).toContain(`\n\nOur venue map is here (${map}).\n`);
    const html = String(alert?.body?.html);
    expect(html).toContain(`href="${map}"`);
    expect(html).toContain(">here</a>");
    expect(html).toContain("(maps.example.com)");
    expect(html).toContain("<strong>venue</strong>");
    expect(html).not.toContain("alert(1)");

    // The couple's thread and the owner's draw it the same way.
    const shown = async (view: Page) => {
      const body = opened(rowOf(view, "Our venue map is"));
      await expect(body.getByRole("link", { name: "here", exact: true })).toHaveAttribute("href", map);
      await expect(body).toContainText("Our venue map is here (maps.example.com).");
      await expect(body.locator("strong", { hasText: "venue" })).toBeVisible();
    };
    const page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    await shown(page);
    await adminPage.goto(`/admin/projects/${p.id}?tab=messages`);
    await shown(adminPage);
  });

  test("Help me write this seeds its notes with the box's words as plain text (a bold word and a link as words, no tags) and an emptied box with nothing, and Use this puts the draft in as paragraphs, its address a link on the thread", async ({
    adminRequest,
    portalPage,
  }) => {
    const p = await newProject(adminRequest, "box assist");
    const map = "https://maps.example.com/assist-barn";
    const draft = `Thanks for the list.\n\nThe venue map is at ${map} if you need it.`;
    const page = await portalPage(p.email);
    // The draft is made up here, since only what the box does with it matters.
    await page.route("**/api/assist/draft", (route) => route.fulfill({ json: { draft } }));
    await page.goto(`/portal/projects/${p.id}`);
    const messages = page.getByRole("region", { name: "Messages", exact: true });
    const box = await editor(page, "Write to Julian");

    // Typed, with a bold word and an address the editor links as it's typed.
    await writeRich(box, "Our ");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.type("venue");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.type(` is the Stone Barn, map at ${map} and parking behind it`);
    const typed = `Our venue is the Stone Barn, map at ${map} and parking behind it`;
    await expect.poll(() => richText(box)).toBe(typed);
    await expect.poll(() => richHtml(box)).toContain("<strong>venue</strong>");
    await expect.poll(() => richLinks(box)).toEqual([{ words: map, href: map }]);

    const notes = messages.getByLabel("Your rough notes");
    await messages.getByRole("button", { name: "Help me write this" }).click();
    await expect(notes).toHaveValue(typed);
    await expect(notes).not.toHaveValue(/</);
    await messages.getByRole("button", { name: "Cancel, keep mine" }).click();

    // Emptied, the box gives the notes nothing.
    await writeRich(box, "");
    await expect.poll(() => richText(box)).toBe("");
    await messages.getByRole("button", { name: "Help me write this" }).click();
    await expect(notes).toHaveValue("");

    // The draft goes in as paragraphs, its address a link.
    await messages.getByRole("button", { name: "Draft this" }).click();
    await messages.getByRole("button", { name: "Use this" }).click();
    const drafted = `<p>Thanks for the list.</p><p>The venue map is at <a href="${map}">${map}</a> if you need it.</p>`;
    await expect.poll(() => richHtml(box)).toBe(drafted);
    await expect.poll(() => richText(box)).toBe(draft);

    await messages.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Sent. I'll see it in my email too." })).toBeVisible();
    expect(await readMessages(p.id, "kind, body_text, body_html")).toEqual([
      { kind: "portal", body_text: draft, body_html: drafted },
    ]);
    const row = opened(rowOf(page, "Thanks for the list."));
    await expect(row.getByRole("link", { name: map, exact: true })).toHaveAttribute("href", map);
  });
});

// The plan Julian writes on the Details tab and "Your plan" in the portal:
// both columns written on a save, the HTML drawn while its text is still the
// plan's text, else the text with each address a named link (a site address
// by its words, another by its host), which the editor starts from too.
test.describe("the plan summary", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("an old text plan holding the portal's address and an outside one shows them as the named links the editor starts from, and a one-word edit saves those links as HTML the portal draws the same way", async ({
    adminRequest,
    adminPage,
    portalPage,
    baseURL,
  }) => {
    const p = await newProject(adminRequest, "old plan");
    const portal = `${baseURL}/portal/projects/${p.id}`;
    const map = "https://maps.example.com/old-plan-barn";
    await patchProject(p.id, { status: "proposal-sent" });
    await seedPlan(p.id, {
      html: null,
      text: `Getting ready at the inn, then the garden ceremony.\nUpdates: ${portal}\nParking: ${map}`,
    });

    const page = await portalPage(p.email);
    const plan = page.getByRole("region", { name: "Your plan" });
    const named = async () => {
      await expect(plan.getByRole("link", { name: LINK_WORDS.portal, exact: true })).toHaveAttribute("href", portal);
      await expect(plan.getByRole("link", { name: "maps.example.com", exact: true })).toHaveAttribute("href", map);
      await expect(plan).not.toContainText(portal);
      await expect(plan).not.toContainText("(maps.example.com)");
    };
    await page.goto(`/portal/projects/${p.id}`);
    await expect(plan).toContainText("then the garden ceremony.");
    await named();

    await adminPage.goto(`/admin/projects/${p.id}?tab=details`);
    const box = await editor(adminPage, "Plan summary");
    await expect
      .poll(() => richLinks(box))
      .toEqual([
        { words: LINK_WORDS.portal, href: portal },
        { words: "maps.example.com", href: map },
      ]);
    await replaceInRich(box, "garden", "rose garden");
    await adminPage.getByRole("button", { name: "Save changes" }).click();
    await expect(adminPage.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    expect(await readProject(p.id, "plan_summary, plan_summary_html")).toEqual({
      plan_summary: `Getting ready at the inn, then the rose garden ceremony.\nUpdates: ${LINK_WORDS.portal} (${portal})\nParking: maps.example.com (${map})`,
      plan_summary_html: `<p>Getting ready at the inn, then the rose garden ceremony.<br>Updates: <a href="${portal}">${LINK_WORDS.portal}</a><br>Parking: <a href="${map}">maps.example.com</a></p>`,
    });

    await page.goto(`/portal/projects/${p.id}`);
    await expect(plan).toContainText("then the rose garden ceremony.");
    await named();
  });

  test("a plan saved with formatting writes both columns and the portal draws its HTML; an older page re-posting the same text keeps the HTML; cleared, it writes \"\" and null, and 'Your plan' and the next step's 'Your plan is below.' go", async ({
    adminRequest,
    portalPage,
  }) => {
    const p = await newProject(adminRequest, "formatted plan");
    await patchProject(p.id, { status: "scheduled" });
    const html = "<p>Getting ready at <strong>the inn</strong>.</p><ul><li>Ceremony at four</li><li>Portraits at golden hour</li></ul>";
    const text = "Getting ready at the inn.\n- Ceremony at four\n- Portraits at golden hour";
    const save = async (fields: Record<string, unknown>) => {
      const res = await adminRequest.post("/api/admin/update", { data: { id: p.id, fields } });
      expect(res.status(), await res.text()).toBe(200);
    };
    const columns = () => readProject(p.id, "plan_summary, plan_summary_html");

    await save({ planSummaryHtml: html });
    expect(await columns()).toEqual({ plan_summary: text, plan_summary_html: html });
    const page = await portalPage(p.email);
    const plan = page.getByRole("region", { name: "Your plan" });
    const next = page.getByRole("region", { name: "Your next step" });
    const drawn = async () => {
      await expect(plan.locator("strong", { hasText: "the inn" })).toBeVisible();
      for (const item of ["Ceremony at four", "Portraits at golden hour"]) {
        await expect(plan.locator("ul > li", { hasText: item })).toBeVisible();
      }
      await expect(plan).not.toContainText("<strong>");
      // Drawn in a div, its paragraph and list side by side, never inside a p.
      await expect(plan.locator("div:has(> p):has(> ul)")).toHaveCount(1);
      await expect(plan.locator("p p, p ul")).toHaveCount(0);
    };
    await page.goto(`/portal/projects/${p.id}`);
    await drawn();
    await expect(next).toContainText("Your plan is below.");

    // An older page posts the same plan as text alone: the HTML stays.
    await save({ planSummary: text });
    expect(await columns()).toEqual({ plan_summary: text, plan_summary_html: html });
    await page.reload();
    await drawn();

    await save({ planSummaryHtml: "<p></p>" });
    expect(await columns()).toEqual({ plan_summary: "", plan_summary_html: null });
    await page.reload();
    await expect(page.getByRole("heading", { name: "Your plan", exact: true })).toHaveCount(0);
    await expect(page.getByText("Getting ready at")).toHaveCount(0);
    await expect(next).toContainText("Write to me here with anything that changes.");
    await expect(next).not.toContainText("Your plan is below.");
  });

  test("a plan whose HTML no longer matches its text (a rollback, an older page) shows the text in the portal and starts the editor from it", async ({
    adminRequest,
    adminPage,
    portalPage,
  }) => {
    const p = await newProject(adminRequest, "stale plan");
    const sentinel = `STALEPLANHTML${Date.now()}`;
    const text = "Getting ready at the inn, as an older page saved it.";
    await patchProject(p.id, { status: "proposal-sent" });
    await seedPlan(p.id, { html: `<p>${sentinel} <strong>words</strong> the text no longer has.</p>`, text });

    const page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    const plan = page.getByRole("region", { name: "Your plan" });
    await expect(plan).toContainText(text);
    await expect(plan).not.toContainText(sentinel);

    await adminPage.goto(`/admin/projects/${p.id}?tab=details`);
    const box = await editor(adminPage, "Plan summary");
    await expect.poll(() => richText(box)).toBe(text);
    expect(await richHtml(box)).not.toContain(sentinel);
  });

  test("a second photographer's page holds none of the plan's HTML, even in its inline payload, and no plan, and View as client draws the HTML plan with no Formatting toolbar", async ({
    adminRequest,
    adminPage,
    portalPage,
  }) => {
    const p = await newProject(adminRequest, "plan shooter");
    await patchProject(p.id, {
      status: "scheduled",
      status_history: [{ status: "new-inquiry" }, { status: "booked" }, { status: "scheduled" }],
    });
    // A sentinel in the HTML column alone: only the owner's and the client's
    // reads select it.
    const sentinel = `PLANHTMLSENTINEL${Date.now()}`;
    await seedPlan(p.id, { html: `<p>${sentinel}</p>`, text: "Ceremony at four, portraits after." });
    const second = stampedAddress("plan shooter");
    const grant = await adminRequest.post("/api/admin/collaborators", {
      data: { action: "add", projectId: p.id, email: second, sendInvite: false },
    });
    expect(grant.status()).toBe(200);

    const page = await portalPage(second);
    await page.goto(`/portal/projects/${p.id}`);
    expect(await page.content()).not.toContain(sentinel);
    await expect(page.getByRole("region", { name: "Call sheet" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Your plan", exact: true })).toHaveCount(0);
    await expect(page.getByText("Ceremony at four")).toHaveCount(0);

    // The plan as Julian formatted it, its text matching, for View as client.
    await seedPlan(p.id, { html: "<p>Ceremony at <strong>four</strong>, portraits after.</p>" });
    await adminPage.goto(`/admin/projects/${p.id}/client`);
    await expect(adminPage.getByText("Viewing as the client")).toBeVisible();
    const plan = adminPage.getByRole("region", { name: "Your plan" });
    await expect(plan).toContainText("Ceremony at four, portraits after.");
    await expect(plan.locator("strong", { hasText: "four" })).toBeVisible();
    await noRichBox(adminPage);
  });
});

// Answers that came without the project's link onto a project with answers
// are held for the owner's review: the client's portal and the owner's "View
// as client" show the project's own answers and never the held ones.
test.describe("answers held for review stay the studio's", () => {
  test.skip(!hasTestStore, "needs the suite's own store (support/own-store.ts)");

  test("neither the client's portal nor View as client shows held answers", async ({
    adminRequest,
    portalPage,
    keyless,
  }) => {
    const p = await newProject(adminRequest, "held answers", { serviceType: "portraiture" });
    const form = (vibe: string, key?: string) => ({
      service: "portraiture",
      project: p.id,
      ...(key ? { key } : {}),
      hp_company: "",
      answers: {
        fullName: p.name,
        email: p.email,
        phone: "(703) 555-0177",
        bookingStatus: "I'm already booked, let's plan",
        package: "Still deciding",
        eventDate: "2027-05-02",
        vibe,
        wardrobeHelp: "No",
        locationPreference: "Outdoor only",
      },
    });
    // With no cookies, as a visitor posts the form.
    const ip = () => ({ "x-forwarded-for": `10.248.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` });
    // The couple's own, with the link; then a set without it, held.
    const own = await keyless.post("/api/questionnaire", { headers: ip(), data: form("E2E own vibe", formKeyFor(p.id)) });
    expect(await own.json()).toEqual({ ok: true, attachedToProject: true });
    const held = await keyless.post("/api/questionnaire", { headers: ip(), data: form("E2E held vibe") });
    expect(await held.json()).toEqual({ ok: true, attachedToProject: false, applied: false });
    expect(String((await readProject(p.id, "questionnaire_pending")).questionnaire_pending)).toContain("E2E held vibe");

    // The client's portal.
    const page = await portalPage(p.email);
    await page.goto(`/portal/projects/${p.id}`);
    const portal = await page.content();
    expect(portal).toContain("E2E own vibe");
    expect(portal).not.toContain("E2E held vibe");
    // The owner's View as client, from the studio's own session.
    const asClient = await adminRequest.get(`/admin/projects/${p.id}/client`);
    expect(asClient.status()).toBe(200);
    const viewed = await asClient.text();
    expect(viewed).toContain("E2E own vibe");
    expect(viewed).not.toContain("E2E held vibe");
  });
});
