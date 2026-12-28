// Projects to draw a shoot plan from, made up, one for each kind of session:
// what each one holds, with enough in it to fill every part of its plan, and
// among it what a plan must never say.

import { tailoredKey } from "../../../src/lib/discovery-guides";
import type { PlanProject } from "../../../src/lib/shoot-plan-pages";
import type { CallSummary } from "../../../src/lib/calls";
import type { ShootBrief } from "../../../src/lib/ai-results";
import { MADE_UP } from "./made-up-plans";

// Words planted where no plan may read: seen on one, something got through.
export const NEVER_PRINTED = {
  budget: "SENTINEL-BUDGET",
  notes: "SENTINEL-NOTES",
  logistics: "SENTINEL-LOGISTICS",
  actions: "SENTINEL-ACTIONS",
  referral: "SENTINEL-REFERRAL",
  unlisted: "SENTINEL-UNLISTED",
  history: "SENTINEL-HISTORY",
  planSummary: "SENTINEL-PLAN",
  held: "SENTINEL-HELD",
  internal: "SENTINEL-INTERNAL",
} as const;

export const TAILORED = "Would your grandmother like a chair by the oak?";
export const TAILORED_MONEY = "Would the $4,800 package or the smaller one suit you better?";

const summary = (told: Partial<CallSummary>): CallSummary => ({
  background: "",
  event: "",
  priorities: "",
  logistics: `They can spend about $5,000. ${NEVER_PRINTED.logistics}`,
  actions: `- Send the contract. ${NEVER_PRINTED.actions}`,
  ...told,
});

// A project as the store holds it: what a plan reads, and what it never does.
export type MadeUpShoot = PlanProject & Record<string, unknown>;

const everyProject = {
  budget: `$5,000 ${NEVER_PRINTED.budget}`,
  referral: NEVER_PRINTED.referral,
  inquiryMessage: NEVER_PRINTED.history,
  planSummary: NEVER_PRINTED.planSummary,
  statusHistory: [{ status: "booked", note: NEVER_PRINTED.history }],
  questionnairePending: JSON.stringify({ vibe: NEVER_PRINTED.held }),
  aiResults: {
    "call-guide": {
      at: "2026-10-01T12:00:00Z",
      result: {
        glance: NEVER_PRINTED.internal,
        angle: NEVER_PRINTED.internal,
        internal: NEVER_PRINTED.internal,
        questions: [TAILORED, TAILORED_MONEY],
        openers: { people: NEVER_PRINTED.internal },
      },
    },
  },
};

export const wedding: MadeUpShoot = {
  ...everyProject,
  id: "00000000-0000-4000-8000-000000000001",
  serviceType: "weddings",
  clientName: "Avery Lane",
  partnerName: "Jordan Reed",
  email: "avery@example.com",
  partnerEmail: "jordan@example.com",
  phone: "(555) 555-0140",
  package: "Premium",
  addOns: [{ name: "Album" }, { name: "Extra hour, $400" }],
  eventDate: "2027-06-05",
  guestCount: 120,
  secondaryDates: [{ label: "Rehearsal dinner", date: "2027-06-04" }],
  collaborators: [{ name: "Sam Hill" }],
  locations: [
    { label: "Stone Barn", address: "1 Farm Road, Leesburg, VA 20175", notes: "Vendors use the side gate." },
    { label: "Venue / location", address: "The Mill House, 4 Mill Lane, Purcellville, VA 20132" },
  ],
  questionnaireAt: "2027-05-28T15:00:00Z",
  questionnaireSnapshot: JSON.stringify({
    ...MADE_UP.weddings,
    package: "Premium",
    familyPortraitsPlanned: "Yes, during cocktail hour / after ceremony",
    referral: NEVER_PRINTED.referral,
    bookingStatus: "I'm already booked, let's plan",
    bundleInterest: ["Wedding Films"],
    essentialsSecondShooter: "Yes",
    engagementFiles: NEVER_PRINTED.unlisted,
  }),
  calls: {
    discovery: {
      heldAt: "2026-10-03T22:00:00Z",
      notes: `They have about $5,000. ${NEVER_PRINTED.notes}`,
      summary: summary({
        background: "Together eight years. Family is everything to them.",
        event: "Everyone sleeps over on the farm.\nTheir venue took $9,000 of it.",
        priorities: "Real moments over posed ones.",
      }),
      answers: {
        "people.how-met": "At a farm stand, in the rain.",
        "people.camera-comfort": "Jordan is. Start with walking shots, not posed ones.",
        "people.most-excited": "Dinner. They planned the night around the long table.",
        "people.stressing": "Rain, and running late.",
        "event.timeline": "Toasts before dinner, not after. Ceremony may slip to 4:30.",
        "event.party-family": "Avery's parents are divorced. Photograph them separately.",
        "event.must-haves": "Jordan's brothers together, first time in six years\nThe handwritten vows",
        "event.vibe": "Like a long dinner with everyone we love.",
        "event.traditions": "A shared cup during the ceremony",
        "event.vendors": "Morgan plans it, and Harbor Sound plays.",
        "priorities.photos-for": "An album, and prints for both sets of parents",
        "priorities.coverage": "Ten hours, under $5,000 if we can",
        "priorities.film": "Not this time.",
        "investment.budget-range": `Around $5,000 ${NEVER_PRINTED.budget}`,
        "investment.deposit": `Two payments ${NEVER_PRINTED.budget}`,
        "close.their-questions": "How long until the photos, and can guests see them too?",
        [tailoredKey(TAILORED)]: "Yes, in the shade.",
        [tailoredKey(TAILORED_MONEY)]: "The smaller one.",
      },
      asked: {
        [tailoredKey(TAILORED)]: TAILORED,
        [tailoredKey(TAILORED_MONEY)]: TAILORED_MONEY,
      },
    },
  },
};

export const portrait: MadeUpShoot = {
  ...everyProject,
  id: "00000000-0000-4000-8000-000000000002",
  serviceType: "portraiture",
  clientName: "Quinn Marsh",
  email: "quinn@example.com",
  phone: "(555) 555-0161",
  package: "Signature",
  eventDate: "2027-04-17",
  locations: [{ label: "", address: "Meridian Hill Park, Washington, DC" }],
  questionnaireAt: "2027-04-02T15:00:00Z",
  questionnaireSnapshot: JSON.stringify({
    fullName: "Quinn Marsh",
    email: "quinn@example.com",
    phone: "555 555 0161",
    instagram: "@quinnmarsh",
    bookingStatus: "I'm already booked, let's plan",
    package: "Signature",
    eventDate: "2027-04-17",
    purpose: ["Personal branding / website", "LinkedIn / professional"],
    endUse: ["Website", "Press kit"],
    vibe: "Editorial",
    outfits: "2",
    outfitDescriptions: "A grey suit, then the green coat.",
    wardrobeHelp: "Yes",
    locationPreference: "Outdoor",
    locationIdeas: "The steps by the fountain, early.",
    inspiration: "https://www.pinterest.com/example/portraits",
    pacingNotes: "I use a cane, so flat paths please.",
    referral: NEVER_PRINTED.referral,
    anythingElse: "I blink a lot.",
  }),
  calls: {
    discovery: {
      answers: {
        "people.what-you-do": "Writes about cities.",
        "people.camera-comfort": "Very shy. Talk the whole time.",
        "event.date-or-deadline": "The book comes out May 20.",
        "event.outfit-changes": "Two, with somewhere to change.",
        "priorities.retouching-level": "Natural. Leave the lines.",
        "priorities.style": "True to color",
        "investment.budget-range": NEVER_PRINTED.budget,
      },
      summary: summary({ background: "Quinn's second book is out in May." }),
    },
  },
};

export const proposal: MadeUpShoot = {
  ...everyProject,
  id: "00000000-0000-4000-8000-000000000003",
  serviceType: "engagements-couples",
  clientName: "Rowan Pike",
  partnerName: "Jordan Bell",
  email: "rowan@example.com",
  partnerEmail: "jordan.bell@example.com",
  phone: "(555) 555-0172",
  package: "Surprise Proposal",
  eventDate: "2027-05-08",
  locations: [{ label: "Lockkeeper's House", address: "10000 Falls Road, Potomac, MD", notes: "The lot fills by five." }],
  questionnaireSnapshot: JSON.stringify({
    fullName: "Rowan Pike",
    email: "rowan@example.com",
    phone: "(555) 555-0172",
    package: "Surprise Proposal",
    eventDate: "2027-05-08",
    partnerFullName: "Jordan Bell",
    relationshipLength: "Six years",
    howWeMet: "On a night bus.",
    vibe: "Playful",
    proposalDate: "2027-05-08",
    proposalTimeOfDay: "18:40",
    proposalLocation: "The overlook past the second lock",
    proposalArrival: "Walking up together",
    proposalHidingPlan: "Behind the sign, with a long lens. I'll wear the red scarf.",
    proposalSignal: "I take my hat off.",
    proposalAccomplices: "My sister Wren, who has the dog.",
    proposalAfterPlan: "Stay by the water for twenty minutes.",
    proposalRingDetails: "My grandmother's, with the date inside.",
    proposalBackupPlan: "The covered bridge, same time.",
    anythingElse: "Please don't text either of us that day.",
  }),
  calls: {
    discovery: {
      heldAt: "2027-04-02T22:00:00Z",
      answers: {
        "people.surprise-partner": "Loves the canal. Would hate a crowd.",
        "event.proposal-plan": "A walk before dinner. Only Wren knows.",
      },
    },
  },
};

export const nothing: MadeUpShoot = {
  id: "00000000-0000-4000-8000-000000000004",
  serviceType: "family-portraits",
  clientName: "Emerson Cole",
  email: "emerson@example.com",
};

export const BRIEF: ShootBrief = {
  headline: "Avery and Jordan's wedding at Stone Barn, June 5, about 120 guests.",
  sections: [
    { heading: "Heads-up", bullets: ["Ceremony at 4:00 (form), 4:30 (call).", "Photograph Avery's parents separately.", "They paid $2,000 of it already."] },
    { heading: "Key people", bullets: ["June walks slowly, so stay close to the house."] },
  ],
};

export const SHOOTS = { wedding, portrait, proposal, nothing };
