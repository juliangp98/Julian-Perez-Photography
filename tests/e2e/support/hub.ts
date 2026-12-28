import type { Page } from "@playwright/test";
import { addMessage, patchProject, seedSummary } from "./test-store";

// One part of a hub page by its title ("Add-ons", "Who gets the emails"): the
// title and all that's under it. The page itself is a section around them.
export const partOf = (page: Page, title: string) =>
  page.locator("section section").filter({ has: page.getByRole("heading", { name: title, exact: true, level: 2 }) });

// What a project's Call, Messages and Details tabs can hold, for the specs of how
// they look (hub-tabs.spec.ts) and their pictures (pictures.spec.ts): a guide
// fitted to the client with some of it answered and the call summed up, a thread
// with a stranger's held email, one that bounced and a summary, someone in Cc, a
// second photographer, and an activity log.
export async function fillTheTabs(id: string) {
  await patchProject(id, {
    referral: "friend-family",
    budget: "$4,000",
    cc_emails: ["planner@venue.example.com"],
    collaborators: [{ email: "second@example.com", name: "Riley Moss", addedAt: "2026-12-04T15:00:00.000Z" }],
    status_history: [
      { status: "contract-signed", changedAt: "2026-11-28T15:00:00.000Z", note: "Contract signed in Square." },
      { from: "note", status: "contract-signed", changedAt: "2026-12-02T15:00:00.000Z", note: "They'd like the barn doors open for the dinner." },
      { status: "planning", changedAt: "2026-12-18T15:00:00.000Z" },
    ],
    ai_results: {
      "call-guide": {
        at: "2026-12-20T15:00:00.000Z",
        // Made from something else than what the project holds now.
        basis: "0123456789abcdef",
        result: {
          glance: "Two places, one hour apart. They care most about family photos and a relaxed evening.",
          angle: "Offer to plan the family photos around dinner, since they already asked.",
          questions: ["Who should be in the first family picture?", "What would make the evening feel relaxed?"],
          internal: "They have a quote from someone else.",
          openers: { people: "You two met at a friend's cookout, right?" },
        },
      },
    },
    calls: {
      discovery: {
        answers: { "people.how-met": "At a friend's cookout, five years ago." },
        asked: { "people.how-met": "How did you two meet? How long have you been together?" },
        notes: "Grandmother walks slowly, keep the family photos close to the house.",
        summary: {
          background: "A relaxed day with the family close by.",
          event: "Ceremony by the oak at 4pm, dinner in the barn.",
          priorities: "Family pictures, golden hour.",
          logistics: "Around $4,000.",
          actions: "Send the timeline.",
        },
        heldAt: "2026-12-10T15:00:00.000Z",
      },
    },
  });
  await addMessage(id, {
    direction: "in",
    status: "unverified",
    fromAddr: "table.plan@example.org",
    statusDetail: "From table.plan@example.org, an address that isn't on this project.",
    subject: "Table plan",
    body: "Here is the table plan for the barn.",
  });
  await addMessage(id, {
    direction: "out",
    status: "bounced",
    subject: "Your timeline",
    body: "Here's the timeline for the day.",
    attachments: [{ filename: "timeline.pdf" }],
  });
  await seedSummary(id, {
    result: {
      standing: "They're planned and paid up, with one question open about dinner.",
      decided: ["Two places", "First look at 2pm"],
      openQuestions: ["Whether the family photos fit before dinner"],
      waitingOnJulian: ["The timeline"],
      keyFacts: [{ fact: "The barn closes at 11pm" }],
    },
  });
}
