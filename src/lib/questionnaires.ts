// Planning questionnaires for booked clients (and serious prospects).
//
// Each questionnaire is a schema that the QuestionnaireForm component renders
// dynamically. To add a new questionnaire, add an entry to QUESTIONNAIRES below
// keyed by ServiceSlug. The form, the index page, the service-page CTA, and
// the API validator all derive from this file — no other edits required.

import type { Package, ServiceSlug } from "./types";
import { earlierPrices, keepsEarlierPrices } from "./price-history";
import { firstName } from "./project-name";
import { services } from "./services-data";
import { QUESTIONNAIRE_UPLOAD_PREFIX, isProjectFile } from "./uploads";

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

export type FieldType =
  | "text"
  | "textarea"
  | "email"
  | "tel"
  | "date"
  | "time"
  | "number"
  | "location" // address / venue field with Google-Places autocomplete (free text retained)
  | "select"
  | "radio"
  | "checkbox"
  | "package" // auto-populated from the service's packages
  | "file"; // uploads to Vercel Blob; value is a JSON-encoded { url, name, size }[]

// Conditional visibility clause used by both fields and sections. Lets a
// question or an entire section appear/disappear based on the value of another
// field — most commonly the booked package, so the form can scale to scope
// (e.g. hide the Reception section when an elopement Mini is selected).
//
//   equals       — show when parent value === this string
//   equalsAny    — show when parent value matches any of these strings
//   notEquals    — show when parent has been answered AND value !== this
//   notEqualsAny — show when parent has been answered AND value ∉ list
//
// `equals`/`equalsAny` default to HIDDEN until the parent is answered.
// `notEquals`/`notEqualsAny` default to VISIBLE when the parent is unset, so
// scope-narrowing rules don't accidentally hide everything before the user
// picks a package.
export type ShowIfClause = {
  id: string;
  equals?: string;
  equalsAny?: string[];
  notEquals?: string;
  notEqualsAny?: string[];
};

// The two names a couple's form asks for: whoever fills it in, then their
// partner.
type CoupleName = "fullName" | "partnerFullName";

export type Field = {
  id: string;
  label: string;
  // A question about one of a couple goes by the first name typed for them,
  // `what` after it ("Alex's parents' names"); `label` asks it before there's
  // a name (askedField).
  named?: { by: CoupleName; what: string };
  // What the answer is called wherever it's read back, when how it's asked
  // depends on who fills in the form (answerLabel).
  readAs?: string;
  type: FieldType;
  required?: boolean;
  placeholder?: string;
  help?: string;
  // The help line for a project that keeps the prices before the catalog's,
  // when it names a price (pricedHelp) or what one covered. formAtPrices puts
  // it in place of `help`, or takes it off.
  earlierHelp?: string;
  options?: string[]; // for select / radio / checkbox
  showIf?: ShowIfClause;
  // About the booking itself (the tier, an add-on, a bundle) rather than the
  // shoot. A second photographer's read of the answers leaves these out.
  booking?: boolean;
  // Asked with a promise that the answer goes no further. A second
  // photographer's read of the answers leaves it out too.
  confidential?: boolean;
  // Asks what may be shared online, or what to leave out. A no or a limit
  // written here holds the answer noted on the project
  // (src/lib/sharing-words.ts).
  sharing?: boolean;
  // File-field-only options:
  accept?: string; // passed to <input accept="…">, defaults to images + PDFs
  maxFiles?: number; // defaults to 10
  maxFileSizeMb?: number; // defaults to 10
};

export type Section = {
  title: string;
  description?: string;
  fields: Field[];
  showIf?: ShowIfClause;
};

export type Questionnaire = {
  slug: ServiceSlug;
  title: string;
  intro: string;
  audience: string; // who this is for ("booked clients" / "serious prospects")
  estimatedMinutes: number;
  sections: Section[];
};

// ----------------------------------------------------------------------------
// Shared building blocks
// ----------------------------------------------------------------------------

const YES_NO = ["Yes", "No", "Not sure yet"];

// A package's or an add-on's price as the forms' own words name it: without
// the plus sign a film's carries, and what one more person adds, from the
// package's note.
type ListedPrice = { price: string; extra: string };

function listedPrice(slug: ServiceSlug, name: string, earlier = false): ListedPrice {
  const today = services.find((s) => s.slug === slug);
  const service = today && earlier ? earlierPrices(today) : today;
  const item: Pick<Package, "price" | "priceNote"> | undefined =
    service?.packages.find((p) => p.name === name) ?? service?.addOns?.find((a) => a.name === name);
  return {
    price: item?.price.replace(/^\+/, "") ?? "",
    extra: item?.priceNote?.match(/\+\$[\d,]+/)?.[0] ?? "",
  };
}

// A help line that names prices: read from the services list, so each is
// typed once, and written a second time at the earlier prices for a project
// that keeps them.
const pricedHelp = (
  line: (price: (slug: ServiceSlug, name: string) => ListedPrice) => string,
): Pick<Field, "help" | "earlierHelp"> => ({
  help: line((slug, name) => listedPrice(slug, name)),
  earlierHelp: line((slug, name) => listedPrice(slug, name, true)),
});

// The one question about what to wear, asked the same way on every form that
// asks it. Clients bring their own outfits; looking at photos of them is a
// favor any client can take, so no package is named as including it.
const outfitOpinion = ({ options = YES_NO, required }: Pick<Field, "options" | "required"> = {}): Field => ({
  id: "wardrobeHelp",
  label: "Want a second opinion on your outfits?",
  type: "radio",
  ...(required ? { required } : {}),
  options,
  help: "You bring your own outfits. Send me photos of what you're considering and I'll tell you what will photograph well.",
});

// Every questionnaire starts with the same "your details" section. Service
// schemas spread this in as their first section so we don't repeat the
// boilerplate fields in every questionnaire.
const yourDetailsSection: Section = {
  title: "Your details",
  description: "So I know who I'm talking to and how to reach you.",
  fields: [
    {
      id: "fullName",
      label: "Your full name",
      type: "text",
      required: true,
    },
    {
      id: "email",
      label: "Email address",
      type: "email",
      required: true,
    },
    {
      id: "phone",
      label: "Phone number",
      type: "tel",
      required: true,
      help: "Best number for day-of and last-minute coordination.",
    },
    {
      id: "instagram",
      label: "Instagram handle (optional)",
      type: "text",
      placeholder: "@yourhandle",
      help: "I like connecting with clients there, but it's optional.",
    },
  ],
};

// Booking-status section — branches the form's tone. Every questionnaire uses
// this as the second section.
function bookingStatusSection(): Section {
  return {
    title: "Booking status",
    description:
      "This questionnaire is built for clients who have already booked, but serious prospects are welcome too. Your answers help me give you a more accurate quote.",
    fields: [
      {
        id: "bookingStatus",
        booking: true,
        label: "Are you already booked, or still exploring?",
        type: "radio",
        required: true,
        options: [
          "I'm already booked, let's plan",
          "I'm strongly considering and want an accurate quote",
        ],
      },
      {
        id: "package",
        booking: true,
        label: "Which package are you booked into (or interested in)?",
        // The renderer resolves the option list at render time from the
        // packages of the questionnaire's own service (see resolvePackageOptions).
        type: "package",
        required: true,
        help: `If you're not sure yet, pick "Still deciding" and we'll talk it through.`,
      },
      {
        id: "eventDate",
        label: "Date of your event / session",
        type: "date",
        required: true,
      },
    ],
  };
}

// ----------------------------------------------------------------------------
// Wedding questionnaire — the comprehensive one
// ----------------------------------------------------------------------------

const weddingQuestionnaire: Questionnaire = {
  slug: "weddings",
  title: "Wedding planning questionnaire",
  intro:
    "Welcome! This is the questionnaire I send to every booked wedding couple. It's how I learn your day inside and out, so I show up prepared. Take your time. You can save your answers and come back later.",
  audience: "Booked and prospective wedding couples",
  estimatedMinutes: 30,
  sections: [
    yourDetailsSection,
    {
      title: "About the two of you",
      fields: [
        {
          id: "partnerFullName",
          label: "Your partner's full name",
          type: "text",
          required: true,
        },
        {
          id: "partnerPronouns",
          label: "Pronouns (yours and your partner's, optional)",
          type: "text",
          placeholder: "e.g. she/her & they/them",
        },
      ],
    },
    bookingStatusSection(),
    {
      title: "Your photography style",
      description:
        "How you want the day to feel when you look back at the gallery. There's no wrong answer. It just helps me lean the right direction.",
      fields: [
        {
          id: "stylePreference",
          label: "Which style speaks to you most?",
          type: "radio",
          required: true,
          options: [
            "Candid / photojournalistic: captured as it happens",
            "Classic / posed: directed portraits",
            "A blend of both: candid moments plus polished portraits",
            "Editorial / fashion-forward: bold and styled",
            "Other",
          ],
        },
        {
          id: "stylePreferenceOther",
          label: "Tell me more about the style you're picturing",
          type: "textarea",
          showIf: { id: "stylePreference", equals: "Other" },
        },
        {
          id: "vibe",
          label:
            "Three words for the mood you want your photos to capture (optional)",
          type: "text",
          placeholder: "e.g. warm, joyful, candid",
        },
      ],
    },
    {
      title: "Engagement session",
      description:
        "Your package includes an engagement session: a relaxed shoot before the wedding. It helps us get comfortable working together, and the photos work well for save-the-dates.",
      // Silver, Premium, and Platinum include a session. (On a Premium from
      // before the catalog's prices it was the session or an album, handled
      // by the earlier help text on the field below.) Essentials and Mini
      // don't, so the section stays hidden for them.
      showIf: { id: "package", equalsAny: ["Silver", "Premium", "Platinum"] },
      fields: [
        {
          id: "engagementWanted",
          label: "Would you like to use your engagement session?",
          type: "radio",
          required: true,
          options: ["Yes, let's do it!", "No, we'll skip it", "Not sure yet"],
          help: "It's 45 minutes with Silver or Premium, and 2 hours with Platinum.",
          earlierHelp: "On Premium, you choose between the session and an heirloom album. Pick 'No' here if you'd rather take the album.",
        },
        {
          id: "engagementLocationIdeas",
          label: "Any dream locations or a vibe you're picturing?",
          type: "textarea",
          placeholder:
            "e.g. where we had our first date, downtown DC, a wooded trail, the beach at golden hour…",
          showIf: { id: "engagementWanted", equals: "Yes, let's do it!" },
        },
        {
          id: "engagementTimeframe",
          label: "Roughly when would you like it?",
          type: "text",
          placeholder:
            "e.g. fall 2026, ~6 months before the wedding, in time for save-the-dates",
          showIf: { id: "engagementWanted", equals: "Yes, let's do it!" },
        },
        {
          id: "engagementNotes",
          label: "Anything else about the session? (optional)",
          type: "textarea",
          showIf: { id: "engagementWanted", equals: "Yes, let's do it!" },
        },
      ],
    },
    {
      title: "Getting ready",
      description:
        "Coverage of prep, hair, makeup, and the small moments before the ceremony.",
      showIf: { id: "package", notEquals: "Mini" },
      fields: [
        {
          id: "gettingReady",
          label: "Would you like getting-ready coverage?",
          type: "radio",
          required: true,
          options: YES_NO,
        },
        {
          id: "gettingReadyAddress",
          label: "Address of your get-ready location",
          type: "textarea",
          showIf: { id: "gettingReady", equals: "Yes" },
        },
        {
          id: "partnerGettingReady",
          label: "Would you like coverage of your partner getting ready?",
          type: "radio",
          required: true,
          options: YES_NO,
          help: "Silver, Premium, and Platinum include a second shooter, and this is the best use of them. Essentials is solo unless you've added a second shooter.",
          showIf: { id: "package", notEquals: "Essentials" },
        },
        {
          id: "partnerGettingReadyAddress",
          label: "Address of your partner's get-ready location",
          type: "textarea",
          showIf: { id: "partnerGettingReady", equals: "Yes" },
        },
        {
          id: "essentialsSecondShooter",
          booking: true,
          label:
            "Are you adding the second-shooter add-on to your Essentials package?",
          type: "radio",
          required: true,
          options: YES_NO,
          ...pricedHelp(
            (listed) =>
              `Essentials is solo by default; second shooter is a ${listed("weddings", "Second shooter (Essentials only)").price} add-on. Lets me know whether to plan for partner getting-ready coverage.`,
          ),
          showIf: { id: "package", equals: "Essentials" },
        },
        {
          id: "firstLook",
          label: "Are you having a first look, first touch, or neither?",
          type: "checkbox",
          required: true,
          options: [
            "First look (with each other)",
            "First touch (no eye contact)",
            "First look with parent / family member",
            "First look with bridal party",
            "No first look. We want to see each other at the aisle",
            "Still deciding",
          ],
        },
        {
          id: "firstLookWith",
          label: "If a first look with someone other than your partner, with whom?",
          type: "text",
          placeholder: "e.g. dad, mom, both parents, sister",
        },
      ],
    },
    {
      title: "Wedding party & details",
      description:
        "The people and details involved in your day.",
      showIf: { id: "package", notEquals: "Mini" },
      fields: [
        {
          id: "weddingParty",
          label: "Wedding party: how many on each side?",
          type: "text",
          required: true,
          placeholder: "e.g. 5 bridesmaids, 5 groomsmen, 2 flower kids",
          help: "Or 'no wedding party'.",
        },
        {
          id: "detailPhotos",
          label: "Detail photos you'd like prioritized",
          type: "checkbox",
          options: [
            "Rings",
            "Invitation suite / stationery flat-lay",
            "Dress hanging shot",
            "Suit / outfit hanging shot",
            "Shoes",
            "Jewelry / heirlooms",
            "Bouquet & florals",
            "Perfume / cologne",
            "Vow books",
            "Something old / new / borrowed / blue",
          ],
          help: "Gather these items in one place before I arrive. I'll photograph them quickly during getting-ready.",
        },
        {
          id: "mustTakePhotos",
          label: "Must-take photo ideas or reference shots",
          type: "textarea",
          placeholder:
            "Specific frames you've seen on Pinterest / Instagram, or family combinations that absolutely cannot be missed (e.g. all four grandparents, fraternity brothers, etc.)",
        },
        {
          id: "uniqueElements",
          label:
            "Anything unique, cultural, or personal you're incorporating that I should know about?",
          type: "textarea",
          placeholder:
            "Cultural traditions, heirloom rituals, surprise performance, unique vows, pet ring-bearer, anything I shouldn't accidentally crop out.",
          help: "The more I know, the more I can anticipate.",
        },
      ],
    },
    {
      title: "Family portrait groupings",
      description:
        "Names and groupings for formal portraits, so I can call people by name and keep the session moving.",
      showIf: { id: "package", notEquals: "Mini" },
      fields: [
        {
          id: "familyPortraitsPlanned",
          label: "Will we be doing formal family portraits?",
          type: "radio",
          required: true,
          options: [
            "Yes, during cocktail hour / after ceremony",
            "Yes, before the ceremony",
            "Minimal: just immediate family",
            "No formal family portraits",
          ],
        },
        {
          id: "brideParentsNames",
          label: "Your parents' names",
          named: { by: "fullName", what: "parents' names" },
          readAs: "Partner 1's parents' names",
          type: "text",
          showIf: {
            id: "familyPortraitsPlanned",
            notEquals: "No formal family portraits",
          },
          help: "First names only, so I can call people by name during portraits.",
        },
        {
          id: "groomParentsNames",
          label: "Your partner's parents' names",
          named: { by: "partnerFullName", what: "parents' names" },
          readAs: "Partner 2's parents' names",
          type: "text",
          showIf: {
            id: "familyPortraitsPlanned",
            notEquals: "No formal family portraits",
          },
        },
        {
          id: "brideSiblingsNames",
          label: "Your siblings' names",
          named: { by: "fullName", what: "siblings' names" },
          readAs: "Partner 1's siblings' names",
          type: "text",
          placeholder: "e.g. Sarah, Michael, Alex",
          showIf: {
            id: "familyPortraitsPlanned",
            notEquals: "No formal family portraits",
          },
        },
        {
          id: "groomSiblingsNames",
          label: "Your partner's siblings' names",
          named: { by: "partnerFullName", what: "siblings' names" },
          readAs: "Partner 2's siblings' names",
          type: "text",
          placeholder: "e.g. James, Emily",
          showIf: {
            id: "familyPortraitsPlanned",
            notEquals: "No formal family portraits",
          },
        },
        {
          id: "grandparentsNames",
          label: "Grandparents attending (both sides)",
          type: "textarea",
          placeholder:
            "e.g. Alex's side: Grandma Rosa, Grandpa Luis. Sam's side: Nana Pat",
          showIf: {
            id: "familyPortraitsPlanned",
            notEquals: "No formal family portraits",
          },
        },
        {
          id: "additionalFamilyGroupings",
          label: "Other specific family groupings you want?",
          type: "textarea",
          placeholder:
            "List any additional groupings beyond the standard ones (couple + each set of parents, couple + siblings, etc.)",
          help: "e.g. 'All the cousins', 'Alex with her aunts', 'Sam with his fraternity brothers'.",
          showIf: {
            id: "familyPortraitsPlanned",
            notEquals: "No formal family portraits",
          },
        },
        {
          id: "familyPortraitNotes",
          label: "Notes about family dynamics I should be aware of",
          type: "textarea",
          help: "VIPs to prioritize, divorced parents needing separate frames, accessibility needs, etc.",
          showIf: {
            id: "familyPortraitsPlanned",
            notEquals: "No formal family portraits",
          },
        },
      ],
    },
    {
      title: "Ceremony",
      description:
        "Coverage of the main event.",
      fields: [
        {
          id: "venueName",
          label: "Ceremony venue name",
          type: "text",
          required: true,
        },
        {
          id: "venueAddress",
          label: "Ceremony venue full address",
          type: "textarea",
          required: true,
        },
        {
          id: "ceremonyIndoorOutdoor",
          label: "Will the ceremony be indoor or outdoor?",
          type: "radio",
          required: true,
          options: ["Indoor", "Outdoor", "Both", "Tented / covered outdoor"],
        },
        {
          id: "weatherBackup",
          label: "What's the rain / weather backup plan?",
          type: "checkbox",
          options: [
            "Indoor backup space at the venue",
            "Tent on standby",
            "Other (I'll describe below)",
            "No backup plan yet (open to suggestions)",
          ],
          help: "Helps me scout and plan for either scenario so we're never caught off guard. Check any that apply.",
          showIf: {
            id: "ceremonyIndoorOutdoor",
            equalsAny: ["Outdoor", "Both", "Tented / covered outdoor"],
          },
        },
        {
          id: "weatherBackupOther",
          label: "Describe your backup plan",
          type: "textarea",
          showIf: { id: "weatherBackup", equals: "Other (I'll describe below)" },
        },
        {
          id: "ceremonyStartTime",
          label: "Ceremony start time",
          type: "time",
          required: true,
        },
        {
          id: "ceremonyType",
          label: "Ceremony type",
          type: "radio",
          required: true,
          options: [
            "Religious",
            "Civil",
            "Cultural",
            "Hybrid (religious + cultural / civil)",
            "Other",
          ],
        },
        {
          id: "expectedCeremonyLength",
          label: "Expected ceremony length",
          type: "radio",
          required: true,
          help: "An honest estimate is fine. I'll cover whatever the day actually runs.",
          options: [
            "Short: under 30 minutes (courthouse, civil)",
            "Standard: 30–45 minutes",
            "Full: 45 minutes to an hour",
            "Extended: over an hour (full Mass, multilingual, cultural)",
          ],
        },
        {
          id: "culturalElements",
          label:
            "Cultural traditions, religious sacraments, or multilingual readings to plan around",
          type: "textarea",
          help: "E.g. Communion, multilingual vows, lasso ceremony, tea ceremony, baraat, garba, jumping the broom, etc. Helps me know what to be ready for and not miss.",
        },
        {
          id: "ceremonyMoments",
          label: "Ceremony moments to prioritize",
          type: "checkbox",
          options: [
            "Processional / walking down the aisle",
            "Ring exchange",
            "Vow reading",
            "First kiss",
            "Recessional",
            "Guests' reactions",
            "Unity candle / sand ceremony / other ritual",
            "Officiant close-ups",
            "Aisle decor and ceremony setup",
          ],
        },
        {
          id: "ceremonyRestrictions",
          label: "Any photography restrictions during the ceremony?",
          type: "textarea",
          required: true,
          placeholder:
            "e.g. no flash, photographer must stay in back, no photos during certain religious moments. Write 'none' if there are none.",
        },
      ],
    },

    {
      title: "Reception",
      description:
        "The fun part! Special entrances, dances, speeches, and other logistics should be specified.",
      showIf: { id: "package", notEquals: "Mini" },
      fields: [
        {
          id: "receptionVenue",
          label: "Reception venue (if different): name and full address",
          type: "textarea",
          required: true,
          help: "Same as the ceremony venue? Just write 'same as ceremony'.",
        },
        {
          id: "guestCount",
          label: "Approximate guest count",
          type: "number",
          required: true,
        },
        {
          id: "receptionMoments",
          label: "Reception moments to prioritize",
          type: "checkbox",
          showIf: { id: "package", notEquals: "Mini" },
          options: [
            "Wedding party grand entrance",
            "Newlywed grand entrance",
            "Speeches / toasts",
            "Table details / centerpieces",
            "Cake cutting & first bites",
            "Bouquet / garter toss",
            "DJ / band performing",
            "Dance floor candids",
            "Guest candids / table visits",
          ],
        },
        {
          id: "specialDances",
          label: "Any special dances planned?",
          type: "checkbox",
          options: [
            "First dance",
            "Parent dance(s)",
            "Anniversary dance",
            "Group / cultural dance",
            "Choreographed routine",
            "None",
          ],
        },
        {
          id: "sunsetPortraits",
          label:
            "Want me to steal you both away for 5–10 minutes of golden-hour / sunset portraits during the reception?",
          type: "radio",
          required: true,
          options: ["Yes, please", "No thanks", "Up to you / surprise me"],
          help: "This is almost always a highlight of the gallery, and I recommend it.",
        },
        {
          id: "sunsetTime",
          label: "Approximate sunset session time",
          type: "time",
          showIf: {
            id: "sunsetPortraits",
            equalsAny: [
              "Yes, please",
              "Up to you / surprise me",
            ]
          },
          help: "Based on the provided date and venue location, this pre-fills an ideal time for sunset portraits. Feel free to adjust to your liking.",
        },
        {
          id: "formalExit",
          label:
            "Are you doing a formal exit (sparklers, glow sticks, bubbles, getaway car, etc.)?",
          type: "radio",
          required: true,
          options: ["Yes, we're exiting in style!", "No, we'll just slip away quietly"],
        },
        {
          id: "formalExitDescription",
          label:
            "Describe your sendoff!",
          type: "textarea",
          showIf: { id: "formalExit", equals: "Yes, we're exiting in style!"},
        },
        {
          id: "additionalReception",
          label:
            "Anything else happening at the reception I should know about?",
          type: "textarea",
          placeholder:
            "Surprise performance, photo booth, late-night snack, choreographed flash mob, tradition I might miss…",
        },
        {
          id: "vendorMeals",
          label: "Will vendors (including me) be provided a meal?",
          type: "radio",
          required: true,
          options: YES_NO,
          help: "Either way is fine. I just plan my breaks differently.",
        },
      ],
    },
    {
      title: "Vendors & coordination",
      description:
        "Your other vendors and key contacts. Check the ones you've booked and a box opens for each. You can send the rest later as you lock them in.",
      showIf: { id: "package", notEquals: "Mini" },
      fields: [
        {
          id: "bookedVendors",
          label: "Which vendors have you booked so far?",
          type: "checkbox",
          options: [
            "Planner / coordinator",
            "Videographer",
            "DJ / band",
            "Florist",
            "Caterer",
            "Hair & makeup",
            "Officiant",
            "Venue coordinator (if separate)",
          ],
          help: "Check any that apply. A contact box appears below for each. One box per type; use the catch-all at the bottom for anyone else (or a second of the same kind).",
        },
        {
          id: "plannerInfo",
          label: "Planner / coordinator: name + contact",
          type: "textarea",
          placeholder: "Name, email, phone",
          showIf: { id: "bookedVendors", equals: "Planner / coordinator" },
        },
        {
          id: "videographerInfo",
          label: "Videographer: name + contact",
          type: "textarea",
          placeholder: "Name, email, phone",
          showIf: { id: "bookedVendors", equals: "Videographer" },
        },
        {
          id: "djInfo",
          label: "DJ / band: name + contact",
          type: "textarea",
          placeholder: "Name, email, phone",
          showIf: { id: "bookedVendors", equals: "DJ / band" },
        },
        {
          id: "floristInfo",
          label: "Florist: name + contact",
          type: "textarea",
          placeholder: "Name, email, phone",
          showIf: { id: "bookedVendors", equals: "Florist" },
        },
        {
          id: "catererInfo",
          label: "Caterer: name + contact",
          type: "textarea",
          placeholder: "Name, email, phone",
          showIf: { id: "bookedVendors", equals: "Caterer" },
        },
        {
          id: "hmuaInfo",
          label: "Hair & makeup: name + contact",
          type: "textarea",
          placeholder: "Name, email, phone",
          showIf: { id: "bookedVendors", equals: "Hair & makeup" },
        },
        {
          id: "officiantInfo",
          label: "Officiant: name + contact",
          type: "textarea",
          placeholder: "Name, email, phone",
          showIf: { id: "bookedVendors", equals: "Officiant" },
        },
        {
          id: "venueCoordinatorInfo",
          label: "Venue coordinator: name + contact",
          type: "textarea",
          placeholder: "Name, email, phone",
          showIf: {
            id: "bookedVendors",
            equals: "Venue coordinator (if separate)",
          },
        },
        {
          id: "otherVendors",
          label: "Any other vendors or key contacts?",
          type: "textarea",
          placeholder:
            "Anyone not listed above: baker, rentals, transportation, a second of any vendor type, etc.",
        },
      ],
    },
    {
      title: "Day-of timeline",
      description:
        "Fill in the times you know and leave the rest blank. This builds the schedule section of your wedding day plan.",
      showIf: { id: "package", notEquals: "Mini" },
      fields: [
        {
          id: "photoStartTime",
          label: "What time should I arrive to start shooting?",
          type: "time",
          required: true,
          help: "Usually 30–60 min before getting-ready coverage begins.",
        },
        {
          id: "gettingReadyTime",
          label: "Getting-ready coverage start time",
          type: "time",
          showIf: { id: "gettingReady", equals: "Yes" },
        },
        {
          id: "firstLookTime",
          label: "First look / first touch time",
          type: "time",
          showIf: {
            id: "firstLook",
            notEqualsAny: [
              "No first look. We want to see each other at the aisle",
              "Still deciding",
            ],
          },
        },
        {
          id: "cocktailHourTime",
          label: "Cocktail hour start time",
          type: "time",
        },
        {
          id: "cocktailHourLocation",
          label:
            "Cocktail hour location (if different from ceremony / reception)",
          type: "text",
          placeholder: "Same as ceremony / reception, or provide address",
        },
        {
          id: "receptionStartTime",
          label: "Reception start time",
          type: "time",
        },
        {
          id: "sendoffTime",
          label: "Expected sendoff / last photo time",
          type: "time",
        },
        {
          id: "timelineNotes",
          label: "Timing constraints or notes",
          type: "textarea",
          help: "Vendor arrival conflicts, venue curfews, hard stops, or anything that might affect the schedule.",
        },
      ],
    },
    {
      title: "Elopement details",
      description:
        "A few quick logistics for your Mini ceremony so the day stays focused on the two of you.",
      showIf: { id: "package", equals: "Mini" },
      fields: [
        {
          id: "elopementWitnesses",
          label: "How many people will be there besides the two of you?",
          type: "number",
          help: "Officiant, witnesses, immediate family: anyone in the room counts.",
        },
        {
          id: "elopementPortraitTime",
          label:
            "Roughly how long do you want for couple + newlywed portraits after the ceremony?",
          type: "text",
          placeholder: "e.g. 30 minutes, an hour walking the venue grounds",
          help: "Mini coverage runs up to 90 minutes. We'll plan ceremony + portraits inside that.",
          earlierHelp: "Mini coverage runs ~2 hours total. We'll plan ceremony + portraits inside that.",
        },
        {
          id: "elopementOutfitChange",
          label: "Will either of you be doing an outfit change?",
          type: "radio",
          options: YES_NO,
        },
      ],
    },
    {
      title: "Wrap-up",
      fields: [
        {
          id: "referral",
          label: "How did you find me?",
          type: "text",
          placeholder: "Instagram, a friend, Google, vendor referral, etc.",
        },
        {
          id: "sharingConsent",
          sharing: true,
          label: "How do you feel about me sharing your photos?",
          type: "radio",
          required: true,
          options: [
            "Yes, share anywhere (website, social, blog, vendor features)",
            "No, please keep all our photos private",
            "Partial (I'll specify below)",
          ],
          help: "This never affects your own gallery or print release. It's only about whether I feature your images in my portfolio and marketing.",
        },
        {
          id: "sharingChannels",
          sharing: true,
          label: "Where is sharing okay?",
          type: "checkbox",
          options: [
            "Website / portfolio",
            "Instagram / Facebook",
            "Blog / vendor features",
          ],
          showIf: { id: "sharingConsent", equals: "Partial (I'll specify below)" },
        },
        {
          id: "sharingPhotoTypes",
          sharing: true,
          label: "Any limits on which photos?",
          type: "checkbox",
          options: [
            "Posed portraits are fine",
            "Candids are fine",
            "Getting-ready photos are fine",
            "Ceremony is fine",
            "Reception is fine",
            "Please avoid photos with our kids / specific guests",
          ],
          showIf: { id: "sharingConsent", equals: "Partial (I'll specify below)" },
        },
        {
          id: "sharingLimits",
          sharing: true,
          label: "Any limit on how many, or where? (optional)",
          type: "text",
          placeholder: "e.g. up to 15 on your site, 5 on social",
          showIf: { id: "sharingConsent", equals: "Partial (I'll specify below)" },
        },
        {
          id: "sharingNotes",
          sharing: true,
          label: "Anything else about sharing? (optional)",
          type: "textarea",
          showIf: { id: "sharingConsent", equals: "Partial (I'll specify below)" },
        },
        {
          id: "inspirationFiles",
          label: "Upload inspiration photos (optional)",
          type: "file",
          help: "Mood-board images, Pinterest saves you've downloaded, or references for the vibe, outfits, or specific shots you love. Images and PDFs, up to 10 files.",
        },
        {
          id: "anythingElse",
          label: "Anything else I should know?",
          type: "textarea",
          placeholder:
            "Family dynamics, accessibility needs, surprises, things you're nervous about. Nothing here gets shared.",
          confidential: true,
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Cultural Milestones (Quinceañera, Sweet 16, Bar/Bat Mitzvah, debuts)
// ----------------------------------------------------------------------------

const culturalMilestonesQuestionnaire: Questionnaire = {
  slug: "cultural-milestones",
  title: "Cultural milestone planning questionnaire",
  intro:
    "Quinceañeras, Sweet 16s, Bar and Bat Mitzvahs, and debuts are once-in-a-lifetime celebrations. This questionnaire helps me show up ready for every tradition, every family combination, and every emotional moment.",
  audience: "Booked and prospective cultural-milestone clients",
  estimatedMinutes: 15,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "About the celebration",
      fields: [
        {
          id: "honoreeName",
          label: "Honoree's full name",
          type: "text",
          required: true,
        },
        {
          id: "celebrationType",
          label: "What type of celebration?",
          type: "radio",
          required: true,
          options: [
            "Quinceañera",
            "Sweet 16",
            "Bat Mitzvah",
            "Bar Mitzvah",
            "Debut",
            "Other (describe in next field)",
          ],
        },
        {
          id: "celebrationOther",
          label: "If 'other', describe the celebration",
          type: "text",
          showIf: { id: "celebrationType", equals: "Other (describe in next field)" },
        },
        {
          id: "language",
          label: "Primary language(s) for the celebration",
          type: "text",
          placeholder: "e.g. Spanish, English, Hebrew, mixed",
        },
      ],
    },
    {
      title: "Ceremony / religious service",
      description:
        "Making sure we commemorate the main event appropriately.",
      showIf: { id: "package", notEquals: "Pre-Event Portraits" },
      fields: [
        {
          id: "religiousService",
          label: "Will there be a religious service or church ceremony?",
          type: "radio",
          required: true,
          options: YES_NO,
        },
        {
          id: "venueName",
          label: "Ceremony / church name",
          type: "text",
          showIf: { id: "religiousService", equals: "Yes" },
        },
        {
          id: "venueAddress",
          label: "Ceremony / church full address",
          type: "textarea",
          showIf: { id: "religiousService", equals: "Yes" },
        },
        {
          id: "ceremonyTime",
          label: "Ceremony start time",
          type: "time",
          showIf: { id: "religiousService", equals: "Yes" },
        },
        {
          id: "ceremonyRestrictions",
          label: "Photography restrictions during the ceremony?",
          type: "textarea",
          placeholder: "e.g. no flash, photographer in balcony only. Write 'none' if none.",
        },
      ],
    },
    {
      title: "Reception",
      description:
        "The fun part! Add any special traditions, VIPs, and moments to capture..",
      showIf: { id: "package", notEquals: "Pre-Event Portraits" },
      fields: [
        {
          id: "receptionVenue",
          label: "Reception venue name and full address",
          type: "textarea",
          required: true,
        },
        {
          id: "guestCount",
          label: "Approximate guest count",
          type: "number",
          required: true,
        },
        {
          id: "courtSize",
          label: "Court / chambelanes / damas: how many?",
          type: "text",
          placeholder: "e.g. 7 damas + 7 chambelanes, or 'no court'",
        },
        {
          id: "traditions",
          label: "Traditional moments to capture",
          type: "checkbox",
          options: [
            "Waltz / vals",
            "Surprise dance",
            "Changing of the shoes",
            "Last doll / última muñeca",
            "Father–daughter dance",
            "Candle ceremony",
            "Blessing / bendición",
            "Toast / brindis",
            "Cake cutting",
            "Court entrance",
          ],
        },
        {
          id: "specialMoments",
          label: "Other special / surprise moments planned",
          type: "textarea",
          placeholder: "Surprise performance, slideshow, choreographed routine…",
        },
      ],
    },
    {
      title: "Pre-event portrait session",
      description:
        "The Full Celebration package includes a separate pre-event session, and Pre-Event Portraits is a standalone version of it.",
      showIf: { id: "package", notEquals: "Reception Coverage" },
      fields: [
        {
          id: "preEventSession",
          label: "Pre-event portrait session: date you'd like to schedule",
          type: "date",
        },
        {
          id: "preEventLocation",
          label: "Preferred location(s) for the pre-event session",
          type: "textarea",
          placeholder: "Park, monument, garden. I can suggest one if you're not sure.",
        },
      ],
    },
    {
      title: "Wrap-up",
      fields: [
        {
          id: "mustTakePhotos",
          label: "Must-take family combinations or shot ideas",
          type: "textarea",
        },
        {
          id: "inspirationFiles",
          label: "Upload reference photos for cultural details or outfits (optional)",
          type: "file",
          help: "Traditional dress details, family heirlooms, specific poses or shots you want to capture. Images and PDFs, up to 10 files.",
        },
        {
          id: "referral",
          label: "How did you find me?",
          type: "text",
        },
        {
          id: "anythingElse",
          label: "Anything else I should know?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Family Celebrations
// ----------------------------------------------------------------------------

const familyCelebrationsQuestionnaire: Questionnaire = {
  slug: "family-celebrations",
  title: "Family celebration planning questionnaire",
  intro:
    "Family events deserve the same documentary eye as a wedding. This questionnaire helps me arrive prepared for the moments that matter most to your family.",
  audience: "Booked and prospective family-celebration clients",
  estimatedMinutes: 8,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "About the celebration",
      fields: [
        {
          id: "celebrationType",
          label: "What kind of celebration?",
          type: "radio",
          required: true,
          options: [
            "1st birthday",
            "Baby shower",
            "Gender reveal",
            "Family reunion",
            "Milestone birthday",
            "Religious milestone (baptism, communion, etc.)",
            "Other",
          ],
        },
        {
          id: "celebrationOther",
          label: "If 'other', describe the celebration",
          type: "text",
          showIf: { id: "celebrationType", equals: "Other" },
        },
        {
          id: "guestOfHonor",
          label: "Guest of honor's name(s)",
          type: "text",
          required: true,
        },
        {
          id: "venueName",
          label: "Venue name",
          type: "text",
          required: true,
        },
        {
          id: "venueAddress",
          label: "Venue full address",
          type: "textarea",
          required: true,
          help: "Backyard, restaurant, event hall: wherever it's happening.",
        },
        {
          id: "guestCount",
          label: "Approximate guest count",
          type: "number",
          required: true,
        },
      ],
    },
    {
      title: "Coverage",
      fields: [
        {
          id: "setupAccess",
          label: "What time can I arrive to capture setup details?",
          type: "time",
          help: "I like to grab cake, decor, table settings, and signage before guests arrive.",
        },
        {
          id: "keyMoments",
          label: "Key moments to capture",
          type: "checkbox",
          options: [
            "Setup / decor details",
            "Guest arrivals",
            "Group / family portrait",
            "Cake cutting / candles",
            "Gift opening",
            "Speeches / toasts",
            "Reveal moment (gender reveal, surprise, etc.)",
            "Kid play / candids",
          ],
        },
        {
          id: "topThree",
          label:
            "If you had to pick the three moments that absolutely cannot be missed, what are they?",
          type: "textarea",
          required: true,
          help: "The Gathering package is 2 hours of coverage. Call out your top 3 so I prioritize them if the schedule gets tight.",
          showIf: { id: "package", equals: "Gathering" },
        },
        {
          id: "formalPortraits",
          label: "Family / group portraits: list the combinations you want",
          type: "textarea",
          placeholder:
            "e.g. immediate family, all grandparents with the baby, all cousins, etc.",
        },
        {
          id: "specialNotes",
          label: "Anything unique or sensitive I should know?",
          type: "textarea",
          placeholder:
            "Family dynamics, accessibility needs, traditions, surprises, custodial considerations, anything.",
        },
      ],
    },
    {
      title: "Wrap-up",
      fields: [
        {
          id: "referral",
          label: "How did you find me?",
          type: "text",
        },
        {
          id: "anythingElse",
          label: "Anything else?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Corporate & Community Events
// ----------------------------------------------------------------------------

const corporateEventsQuestionnaire: Questionnaire = {
  slug: "corporate-community-events",
  title: "Corporate / community event planning questionnaire",
  intro:
    "This brief tells me who matters, what to capture, and how the photos will be used.",
  audience: "Booked and prospective corporate / community event clients",
  estimatedMinutes: 10,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "About the event",
      fields: [
        {
          id: "organization",
          label: "Organization or company name",
          type: "text",
          required: true,
        },
        {
          id: "eventName",
          label: "Event name",
          type: "text",
          required: true,
        },
        {
          id: "eventType",
          label: "Event type",
          type: "radio",
          required: true,
          options: [
            "Conference / multi-day program",
            "Speaker panel / single session",
            "Gala / fundraiser",
            "Hill / advocacy reception",
            "Corporate reception / mixer",
            "Holiday party",
            "Product launch",
            "Apartment / community resident event",
            "Other",
          ],
        },
        {
          id: "venueName",
          label: "Venue name",
          type: "text",
          required: true,
        },
        {
          id: "venueAddress",
          label: "Venue full address",
          type: "textarea",
          required: true,
        },
        {
          id: "multiDay",
          label: "Is this a multi-day event?",
          type: "radio",
          required: true,
          options: YES_NO,
          showIf: { id: "package", notEquals: "Multi-Day Conference" },
        },
        {
          id: "multiDaySchedule",
          label: "Days and hours of coverage needed",
          type: "textarea",
          showIf: { id: "multiDay", equals: "Yes" },
          placeholder: "e.g. Mon Oct 14, 8am–6pm; Tue Oct 15, 9am–4pm",
        },
        {
          id: "conferenceSchedule",
          label: "Multi-day program: paste the daily schedule",
          type: "textarea",
          required: true,
          placeholder:
            "e.g. Day 1 (Mon Oct 14) 8am–6pm: keynote + breakouts. Day 2 (Tue Oct 15) 9am–4pm: workshops + closing reception.",
          showIf: { id: "package", equals: "Multi-Day Conference" },
        },
        {
          id: "expectedAttendance",
          label: "Approximate attendance",
          type: "number",
        },
      ],
    },
    {
      title: "Program & coverage priorities",
      fields: [
        {
          id: "runOfShow",
          label: "Schedule / run-of-show: paste it or summarize key moments",
          type: "textarea",
          required: true,
        },
        {
          id: "vips",
          label:
            "VIPs, speakers, or attendees I should prioritize (names, titles, where they'll be)",
          type: "textarea",
        },
        {
          id: "shotPriorities",
          label: "Shot priorities",
          type: "checkbox",
          options: [
            "Speakers on stage",
            "Audience reactions",
            "Posed grip-and-grins",
            "Networking / candids",
            "Sponsor logos & signage",
            "Branded backdrops / step-and-repeat",
            "Setup / venue details",
            "Awards presentation",
            "Behind-the-scenes",
          ],
        },
        {
          id: "logoCapture",
          label: "Specific sponsor logos / signage that MUST appear in photos",
          type: "textarea",
          placeholder:
            "Sponsors paying for logo placement, partner brands, activation walls, etc.",
          showIf: { id: "package", notEquals: "Community Event" },
        },
      ],
    },
    {
      title: "Deliverables & usage",
      fields: [
        {
          id: "sameDay",
          label: "Same-day social selects needed?",
          type: "radio",
          required: true,
          options: ["Yes, during event", "Yes, by end of day", "No"],
        },
        {
          id: "usage",
          label: "How will the photos be used?",
          type: "checkbox",
          options: [
            "Social media",
            "Press release",
            "Annual report",
            "Marketing collateral",
            "Website hero / banners",
            "Internal slack / newsletter",
            "Sponsor recap deck",
          ],
        },
        {
          id: "press",
          label: "Will I need press credentials or pre-clearance?",
          type: "radio",
          required: true,
          options: YES_NO,
          showIf: { id: "package", notEquals: "Community Event" },
        },
        {
          id: "pressContact",
          label: "Press / clearance contact name and email",
          type: "text",
          showIf: { id: "press", equals: "Yes" },
        },
        {
          id: "residentVibes",
          label:
            "Tone you want the photos to convey for residents / community",
          type: "checkbox",
          options: [
            "Warm and welcoming",
            "Active / lively",
            "Relaxed / candid",
            "Polished / branded for property marketing",
          ],
          help: "Helps me set the mood and pick which candids to lean into for the gallery.",
          showIf: { id: "package", equals: "Community Event" },
        },
      ],
    },
    {
      title: "Wrap-up",
      fields: [
        {
          id: "onSiteContact",
          label: "On-site point of contact (name + cell)",
          type: "text",
          required: true,
        },
        {
          id: "anythingElse",
          label: "Anything else?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Concerts & Performances
// ----------------------------------------------------------------------------

const concertsPerformancesQuestionnaire: Questionnaire = {
  slug: "concerts-performances",
  title: "Concert / performance planning questionnaire",
  intro:
    "Concert and stage photography is its own discipline. The light changes fast and there are no second chances. This brief helps me work with your stage manager and lighting crew so I'm never in the way of the show.",
  audience: "Booked and prospective artists, venues, and event organizers",
  estimatedMinutes: 8,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "About the show",
      fields: [
        {
          id: "billing",
          label: "Performing artist(s) / billing",
          type: "textarea",
          required: true,
          placeholder: "Headliner, openers, order of performance",
        },
        {
          id: "venueName",
          label: "Venue name",
          type: "text",
          required: true,
        },
        {
          id: "venueAddress",
          label: "Venue full address",
          type: "textarea",
          required: true,
        },
        {
          id: "doorsTime",
          label: "Doors time",
          type: "time",
        },
        {
          id: "showStart",
          label: "Show start time",
          type: "time",
          required: true,
        },
        {
          id: "setSchedule",
          label: "Set schedule (acts, set lengths, expected end)",
          type: "textarea",
          required: true,
        },
      ],
    },
    {
      title: "Access & restrictions",
      description:
        "Concert-specific access (soundcheck, backstage, 3-song rule) is hidden automatically when you book the Recital / Showcase package. Those shows have different etiquette.",
      fields: [
        {
          id: "soundcheckAccess",
          label: "Will I have soundcheck access?",
          type: "radio",
          required: true,
          options: YES_NO,
          showIf: { id: "package", notEquals: "Recital / Showcase" },
        },
        {
          id: "soundcheckTime",
          label: "Soundcheck time",
          type: "time",
          showIf: { id: "soundcheckAccess", equals: "Yes" },
        },
        {
          id: "rehearsalAccess",
          label:
            "Will I have rehearsal / dress-rehearsal access ahead of the show?",
          type: "radio",
          options: YES_NO,
          help: "Rehearsal coverage is often the cleanest way to get cast and crew portraits before the lights drop.",
          showIf: { id: "package", equals: "Recital / Showcase" },
        },
        {
          id: "rehearsalTime",
          label: "Rehearsal start time",
          type: "time",
          showIf: { id: "rehearsalAccess", equals: "Yes" },
        },
        {
          id: "backstage",
          label: "Will I have backstage / green-room access?",
          type: "radio",
          required: true,
          options: YES_NO,
          showIf: { id: "package", notEquals: "Recital / Showcase" },
        },
        {
          id: "backstageRecital",
          label: "Will I have backstage / dressing-room access for posed cast shots?",
          type: "radio",
          options: YES_NO,
          showIf: { id: "package", equals: "Recital / Showcase" },
        },
        {
          id: "threeSongRule",
          label: "Does the artist enforce a 3-song / no-flash rule?",
          type: "radio",
          required: true,
          options: ["Yes, 3 songs no flash", "Yes, other restriction (describe below)", "No"],
          showIf: { id: "package", notEquals: "Recital / Showcase" },
        },
        {
          id: "shotRestrictions",
          label: "Other photo restrictions or requirements",
          type: "textarea",
          placeholder:
            "Photo pit only, no audience-side shots, no posting before X, watermark required, etc.",
        },
      ],
    },
    {
      title: "Coverage priorities & deliverables",
      fields: [
        {
          id: "shotPriorities",
          label: "What should I prioritize?",
          type: "checkbox",
          options: [
            "Headliner: full set",
            "Openers",
            "Crowd / audience reactions",
            "Lighting moments / stage atmosphere",
            "Backstage / artist candids",
            "Soundcheck",
            "Load-in / load-out",
            "Merch / venue details",
          ],
          showIf: { id: "package", notEquals: "Recital / Showcase" },
        },
        {
          id: "recitalPriorities",
          label: "What should I prioritize for the recital / showcase?",
          type: "checkbox",
          options: [
            "Performance moments on stage",
            "Posed full-cast group shot",
            "Posed shots by act / number",
            "Solo performer portraits",
            "Director / instructor candids",
            "Curtain call",
            "Backstage candids",
            "Flowers / award presentations",
          ],
          showIf: { id: "package", equals: "Recital / Showcase" },
        },
        {
          id: "sameDay",
          label: "Same-day social selects?",
          type: "radio",
          required: true,
          options: ["Yes, during set", "Yes, by end of night", "No"],
        },
        {
          id: "usage",
          label: "How will the photos be used?",
          type: "checkbox",
          options: [
            "Artist social media",
            "Venue social / website",
            "Press / publication",
            "Tour book / merchandise",
            "Sponsor / promoter recap",
          ],
        },
      ],
    },
    {
      title: "Wrap-up",
      fields: [
        {
          id: "stageManagerContact",
          label: "Stage manager / on-site contact (name + cell)",
          type: "text",
          required: true,
          help: "For Recital / Showcase packages this is usually the director or program coordinator.",
        },
        {
          id: "anythingElse",
          label: "Anything else?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Maternity
// ----------------------------------------------------------------------------

const maternityQuestionnaire: Questionnaire = {
  slug: "maternity",
  title: "Maternity session planning questionnaire",
  intro:
    "Maternity sessions are paced around your comfort. This questionnaire helps me plan a session that feels easy and looks like the version of this chapter you'll want to remember.",
  audience: "Booked and prospective maternity clients",
  estimatedMinutes: 6,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "About the session",
      fields: [
        {
          id: "dueDate",
          label: "Due date",
          type: "date",
          required: true,
        },
        {
          id: "weeksAtSession",
          label: "How many weeks along will you be at the session?",
          type: "number",
        },
        {
          id: "sessionType",
          label: "What kind of vibe are you hoping for?",
          type: "radio",
          required: true,
          options: [
            "Soft / outdoor / golden hour",
            "Clean backdrop (a rented studio is an add-on)",
            "Both",
            "In-home / lifestyle",
            "Open to suggestions",
          ],
        },
        outfitOpinion({ required: true }),
      ],
    },
    {
      title: "Who's in the session",
      fields: [
        {
          id: "partner",
          label: "Will your partner be in the photos?",
          type: "radio",
          required: true,
          options: YES_NO,
        },
        {
          id: "siblings",
          label: "Will any siblings or kids be in the photos?",
          type: "radio",
          required: true,
          options: YES_NO,
        },
        {
          id: "siblingDetails",
          label: "If yes, names and ages",
          type: "text",
          showIf: { id: "siblings", equals: "Yes" },
        },
        {
          id: "pets",
          label: "Bringing any pets?",
          type: "radio",
          required: true,
          options: YES_NO,
        },
      ],
    },
    {
      title: "Comfort & wrap-up",
      fields: [
        {
          id: "healthConsiderations",
          label:
            "Any pacing, comfort, or health considerations I should plan around?",
          type: "textarea",
          placeholder:
            "Bed rest, swelling, stairs, time of day that feels best, etc. I'll plan around it.",
        },
        {
          id: "inspiration",
          label: "Inspiration links or references",
          type: "textarea",
          placeholder: "Pinterest, Instagram saves, anything you've been gathering.",
        },
        {
          id: "inspirationFiles",
          label: "Upload wardrobe or pose inspiration (optional)",
          type: "file",
          help: "Mood-board images, wardrobe shots, or specific poses you've been saving. Images and PDFs, up to 10 files.",
        },
        {
          id: "anythingElse",
          label: "Anything else?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Newborn & First Year
// ----------------------------------------------------------------------------

const newbornQuestionnaire: Questionnaire = {
  slug: "newborn",
  title: "Newborn & first-year planning questionnaire",
  intro:
    "Newborn sessions are slow, quiet, and built around the baby's pace. This questionnaire helps me plan around your home, your family, and the chapter you're in.",
  audience: "Booked and prospective newborn / first-year clients",
  estimatedMinutes: 6,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "About the baby",
      fields: [
        {
          id: "babyName",
          label: "Baby's name (or 'TBD')",
          type: "text",
          required: true,
        },
        {
          id: "birthDate",
          label: "Baby's birth date (or due date)",
          type: "date",
          required: true,
        },
        {
          id: "sessionWindow",
          label: "Best 3-day window for the session",
          type: "text",
          required: true,
          help: "Newborn sessions are best in the first 2–3 weeks.",
          placeholder: "e.g. Aug 12–14",
        },
      ],
    },
    {
      title: "Session details",
      fields: [
        {
          id: "address",
          label: "Address where the session will take place",
          type: "textarea",
          required: true,
        },
        {
          id: "siblings",
          label: "Will siblings be part of the session?",
          type: "radio",
          required: true,
          options: YES_NO,
        },
        {
          id: "siblingDetails",
          label: "Sibling names and ages",
          type: "text",
          showIf: { id: "siblings", equals: "Yes" },
        },
        {
          id: "pets",
          label: "Will any pets be in the photos?",
          type: "radio",
          required: true,
          options: YES_NO,
        },
        {
          id: "heirlooms",
          label:
            "Heirlooms or meaningful items you'd like included (blanket, jewelry, books)?",
          type: "textarea",
        },
        outfitOpinion({ required: true }),
      ],
    },
    {
      title: "Wrap-up",
      fields: [
        {
          id: "feedingNotes",
          label: "Feeding / sleep notes I should plan around",
          type: "textarea",
          placeholder:
            "Best feeding window, nap schedule, anything that affects timing.",
        },
        {
          id: "inspirationFiles",
          label: "Upload heirloom items or reference photos (optional)",
          type: "file",
          help: "Family heirlooms (blankets, outfits), nursery details, or reference photos of the look you'd like to capture. Images and PDFs, up to 10 files.",
        },
        {
          id: "anythingElse",
          label: "Anything else?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Portraiture
// ----------------------------------------------------------------------------

const portraitureQuestionnaire: Questionnaire = {
  slug: "portraiture",
  title: "Portrait session planning questionnaire",
  intro:
    "Portrait sessions feel best when we've talked through the location and what you want the photos to do for you before we shoot. This brief helps me plan a session you'll actually enjoy and walk away with a set of photos you love.",
  audience: "Booked and prospective portraiture clients",
  estimatedMinutes: 7,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "What the session is for",
      fields: [
        {
          id: "purpose",
          label: "What are these photos for?",
          type: "checkbox",
          options: [
            "Personal branding / website",
            "Creative portfolio / artist book",
            "LinkedIn / professional",
            "Dating-app refresh",
            "Anniversary or partner gift",
            "Print / wall art",
            "Just because I deserve it",
            "Other",
          ],
        },
        {
          id: "purposeOther",
          label: "If 'other', what are they for?",
          type: "text",
          showIf: { id: "purpose", equals: "Other" },
        },
        {
          id: "endUse",
          label: "Where will the photos live?",
          type: "checkbox",
          options: [
            "Personal social media",
            "Brand / business social",
            "Website",
            "Press kit",
            "Print",
            "Private use only",
          ],
        },
      ],
    },
    {
      title: "Look & vibe",
      fields: [
        {
          id: "vibe",
          label: "What kind of vibe are you hoping for?",
          type: "radio",
          required: true,
          options: [
            "Soft / outdoor / golden hour",
            "Clean backdrop (a rented studio is an add-on)",
            "Urban / street",
            "Editorial / moody",
            "Documentary / lifestyle",
            "Open to your suggestions",
          ],
        },
        {
          id: "outfits",
          label: "How many outfits are you planning?",
          type: "number",
          help: "Premium includes unlimited; Signature includes 2; Essentials includes 1.",
        },
        {
          id: "outfitDescriptions",
          label: "Describe your outfit ideas",
          type: "textarea",
          placeholder:
            "Color, formal vs. casual, anything you have in mind. I can help finalize if you're stuck.",
        },
        outfitOpinion({ required: true }),
      ],
    },
    {
      title: "Location",
      fields: [
        {
          id: "locationPreference",
          label: "Where would you like to shoot?",
          type: "radio",
          required: true,
          options: [
            "Outdoors",
            "A rented studio (an add-on)",
            "Both",
            "Open to suggestions",
          ],
        },
        {
          id: "locationIdeas",
          label: "Specific locations you have in mind",
          type: "textarea",
          placeholder:
            "Park, neighborhood, monument, a meaningful spot. List anything, or write 'none, surprise me'.",
        },
      ],
    },
    {
      title: "Wrap-up",
      fields: [
        {
          id: "inspiration",
          label: "Inspiration links or references",
          type: "textarea",
          placeholder:
            "Pinterest, Instagram saves, photos you love. Drop links or describe.",
        },
        {
          id: "inspirationFiles",
          label: "Upload mood-board or wardrobe photos (optional)",
          type: "file",
          help: "Mood-board images, wardrobe shots, or reference portraits you've been saving. Images and PDFs, up to 10 files.",
        },
        {
          id: "pacingNotes",
          label: "Anything I should plan around (pacing, accessibility, anxiety with cameras, etc.)?",
          type: "textarea",
          help: "I shoot at the pace that works for you. The more I know, the smoother it goes.",
        },
        {
          id: "referral",
          label: "How did you find me?",
          type: "text",
        },
        {
          id: "anythingElse",
          label: "Anything else?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Graduation
// ----------------------------------------------------------------------------

const graduationQuestionnaire: Questionnaire = {
  slug: "graduation",
  title: "Graduation session planning questionnaire",
  intro:
    "This brief helps me plan around your school, your locations, and the people who got you here. It also lets me handle any National Mall permits ahead of time.",
  audience: "Booked and prospective graduation clients",
  estimatedMinutes: 6,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "About the graduate",
      fields: [
        {
          id: "graduateName",
          label: "Graduate's full name",
          type: "text",
          required: true,
          help: "If this is a Study Group session, list yours. We'll capture each grad's name in the next section.",
        },
        {
          id: "school",
          label: "School / university name",
          type: "text",
          required: true,
        },
        {
          id: "degree",
          label: "Degree / program (e.g. BS Biology, MBA, JD)",
          type: "text",
          required: true,
        },
        {
          id: "graduationDate",
          label: "Official graduation / commencement date",
          type: "date",
          required: true,
        },
        {
          id: "capGownAvailable",
          label: "Will you have your cap and gown by the session?",
          type: "radio",
          required: true,
          options: YES_NO,
        },
        {
          id: "capGownColors",
          label: "Cap & gown colors / hood colors / honors stoles",
          type: "text",
          placeholder: "Helpful for planning backdrops and outfit pairings.",
        },
      ],
    },
    {
      title: "Session type & people",
      fields: [
        {
          id: "sessionType",
          label: "Which kind of grad session are you booked into?",
          type: "radio",
          required: true,
          options: [
            "Solo (Signature or Mini Cap & Gown)",
            "Study Group (squad of grads)",
            "Family Graduation Session",
          ],
        },
        {
          id: "additionalGrads",
          label: "Number of additional graduates in your squad",
          type: "number",
          ...pricedHelp(
            (listed) =>
              `Study Group base covers 2 graduates; each additional grad is ${listed("graduation", "Study Group Session").extra}.`,
          ),
          showIf: { id: "sessionType", equals: "Study Group (squad of grads)" },
        },
        {
          id: "squadNames",
          label: "Names of the other graduates and their schools / programs",
          type: "textarea",
          showIf: { id: "sessionType", equals: "Study Group (squad of grads)" },
        },
        {
          id: "familyCount",
          label: "Number of family members joining",
          type: "number",
          ...pricedHelp(
            (listed) =>
              `Family Graduation base covers 4 people; each additional family member is ${listed("graduation", "Family Graduation Session").extra}.`,
          ),
          showIf: { id: "sessionType", equals: "Family Graduation Session" },
        },
        {
          id: "familyMembers",
          label: "Names of family members and their relationship to the graduate",
          type: "textarea",
          placeholder: "e.g. mom (Maria), dad (Luis), little sister (Ana, 8)",
          showIf: { id: "sessionType", equals: "Family Graduation Session" },
        },
        {
          id: "mustTakeCombos",
          label: "Must-take family / group combinations",
          type: "textarea",
          placeholder:
            "Specific combos you want: solo with mom, all siblings, grandparents, etc.",
          showIf: { id: "sessionType", equals: "Family Graduation Session" },
        },
      ],
    },
    {
      title: "Location & permits",
      fields: [
        {
          id: "locationIdeas",
          label: "Locations you have in mind",
          type: "checkbox",
          options: [
            "On campus",
            "Lincoln Memorial",
            "U.S. Capitol",
            "Jefferson Memorial",
            "Tidal Basin / Cherry Blossoms",
            "Washington Monument",
            "Library of Congress",
            "Georgetown",
            "DC neighborhood I love",
            "Open to your suggestions",
          ],
        },
        {
          id: "campusName",
          label: "If on-campus, what campus and what spots?",
          type: "textarea",
          placeholder:
            "Specific landmarks, buildings, or areas of campus that mean something to you.",
        },
        {
          id: "permitAssistance",
          label:
            "Want me to handle the National Mall / monument permit?",
          type: "radio",
          required: true,
          options: YES_NO,
          ...pricedHelp(
            (listed) =>
              `Permit handling is a ${listed("graduation", "National Mall / Monument permit handling").price} add-on. Required for the Mall and most monument areas.`,
          ),
        },
        {
          id: "outfits",
          label: "How many outfits will you bring?",
          type: "number",
          help: "Signature Graduate includes 2 outfits; Mini Cap & Gown includes 1.",
        },
      ],
    },
    {
      title: "Wrap-up",
      fields: [
        {
          id: "inspiration",
          label: "Pose ideas or inspiration links",
          type: "textarea",
          placeholder: "Pinterest, Instagram, or specific shots you've seen and loved.",
        },
        {
          id: "props",
          label: "Bringing any props? (diploma, school flag, stole, sash, etc.)",
          type: "text",
        },
        {
          id: "referral",
          label: "How did you find me?",
          type: "text",
        },
        {
          id: "anythingElse",
          label: "Anything else?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Corporate Headshots
// ----------------------------------------------------------------------------

const corporateHeadshotsQuestionnaire: Questionnaire = {
  slug: "corporate-headshots",
  title: "Headshots planning questionnaire",
  intro:
    "Headshot sessions are quick on the day of, but the more I know about your branding, end use, and team logistics ahead of time, the more polished the result.",
  audience: "Booked and prospective headshot clients (individuals and teams)",
  estimatedMinutes: 6,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "Session type",
      fields: [
        {
          id: "sessionType",
          label: "Individual or team session?",
          type: "radio",
          required: true,
          options: [
            "Individual (one person)",
            "Team Bundle (5+ people)",
            "On-site Half-Day (up to 20 headshots at your office)",
          ],
        },
        {
          id: "company",
          label: "Company / organization name",
          type: "text",
        },
        {
          id: "teamSize",
          label: "Approximate headcount for the team session",
          type: "number",
          ...pricedHelp(
            (listed) =>
              `Team Bundle has a 5-person minimum at ${listed("corporate-headshots", "Team Bundle").price}/person. On-site Half-Day covers up to 20.`,
          ),
          showIf: { id: "sessionType", equals: "Team Bundle (5+ people)" },
        },
        {
          id: "halfDayHeadcount",
          label: "Approximate headcount for the half-day session",
          type: "number",
          showIf: { id: "sessionType", equals: "On-site Half-Day (up to 20 headshots at your office)" },
        },
      ],
    },
    {
      title: "Location & logistics",
      fields: [
        {
          id: "locationType",
          label: "Where should we shoot?",
          type: "radio",
          required: true,
          options: ["On-site (I come to you)", "A rented studio (an add-on)", "Either / open"],
        },
        {
          id: "locationAddress",
          label: "On-site address",
          type: "textarea",
          showIf: { id: "locationType", equals: "On-site (I come to you)" },
          help: "Include any access notes, loading dock, parking, freight elevator, etc.",
        },
        {
          id: "spaceAvailable",
          label: "Space available for setup",
          type: "textarea",
          placeholder:
            "I need ~10x10 ft of clear floor space and a power outlet. Conference room, open office, lobby: whatever you have.",
          showIf: { id: "locationType", equals: "On-site (I come to you)" },
        },
        {
          id: "scheduling",
          label: "How should team headshot scheduling work?",
          type: "radio",
          options: [
            "Block schedule (I book 15-min slots in advance)",
            "Drop-in (people stop by when free)",
            "Mix of both",
          ],
          showIf: { id: "sessionType", equals: "Team Bundle (5+ people)" },
        },
        {
          id: "deadline",
          label: "Hard deadline for delivery (if any)",
          type: "date",
          help: "e.g. an annual report drop, a press release, a website launch.",
        },
      ],
    },
    {
      title: "Look, branding & end use",
      fields: [
        {
          id: "background",
          label: "Background preference",
          type: "radio",
          required: true,
          options: [
            "Neutral / clean (white, gray, navy)",
            "Branded / colored (match brand palette)",
            "Multiple backgrounds",
            "Office / on-location environmental",
            "Open to your recommendation",
          ],
        },
        {
          id: "brandColors",
          label: "If branded, what are your brand colors?",
          type: "text",
          showIf: { id: "background", equals: "Branded / colored (match brand palette)" },
        },
        {
          id: "retouchingStyle",
          label: "Retouching style preference",
          type: "radio",
          required: true,
          options: [
            "Natural: clean up obvious distractions only",
            "Polished: softer skin, even tones",
            "Heavier: magazine-style finish",
          ],
          help: "All packages include retouched final selects.",
        },
        outfitOpinion({ required: true }),
        {
          id: "endUse",
          label: "Where will the headshots be used?",
          type: "checkbox",
          options: [
            "LinkedIn",
            "Company About / Team page",
            "Press kit / media",
            "Internal directory",
            "Email signature",
            "Conference / speaker bios",
            "Annual report",
          ],
        },
      ],
    },
    {
      title: "Wrap-up",
      fields: [
        {
          id: "accessibility",
          label: "Accessibility or pacing considerations for the team",
          type: "textarea",
          placeholder:
            "Mobility, lighting sensitivity, language considerations, scheduling around prayer / breaks. Anything I should plan around.",
        },
        {
          id: "onSiteContact",
          label: "On-site point of contact (name + cell)",
          type: "text",
          showIf: { id: "locationType", equals: "On-site (I come to you)" },
        },
        {
          id: "referral",
          label: "How did you find me?",
          type: "text",
        },
        {
          id: "anythingElse",
          label: "Anything else?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Engagements & Couples — branches on session purpose (Surprise vs everything else)
// ----------------------------------------------------------------------------

const engagementsCouplesQuestionnaire: Questionnaire = {
  slug: "engagements-couples",
  title: "Engagement & couples session questionnaire",
  intro:
    "A few questions so I can plan a session that feels like the two of you. Whether it's an engagement, an anniversary, a surprise proposal, or just because, your answers help me show up with the right plan.",
  audience: "Booked and prospective engagement / couples clients",
  estimatedMinutes: 8,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "About the two of you",
      fields: [
        {
          id: "partnerFullName",
          label: "Your partner's name",
          type: "text",
          required: true,
        },
        {
          id: "relationshipLength",
          label: "How long have you been together?",
          type: "text",
          required: true,
          placeholder: "e.g. 3 years, 8 months",
        },
        {
          id: "howWeMet",
          label: "How did you two meet? (one or two lines)",
          type: "textarea",
        },
        {
          id: "vibe",
          label: "How would you describe your dynamic together?",
          type: "radio",
          required: true,
          options: [
            "Quiet & cinematic",
            "Playful & goofy",
            "Glam & editorial",
            "Warm documentary",
            "Other / not sure",
          ],
        },
      ],
    },
    {
      title: "Surprise proposal logistics",
      description:
        "Everything I need to stay invisible until the moment, then pivot into a portrait session right after.",
      showIf: { id: "package", equals: "Surprise Proposal" },
      fields: [
        {
          id: "proposalDate",
          label: "Proposal date",
          type: "date",
          required: true,
        },
        {
          id: "proposalTimeOfDay",
          label: "Approximate time of day",
          type: "time",
          required: true,
        },
        {
          id: "proposalLocation",
          label: "Proposed location (the spot itself)",
          type: "textarea",
          required: true,
          help: "Be as specific as possible: the bench by the south fountain, the second overlook on the trail, etc.",
        },
        {
          id: "proposalArrival",
          label: "How will you arrive at the spot?",
          type: "radio",
          required: true,
          options: [
            "Walking (we'll just show up)",
            "Driving / parking nearby",
            "Surprise outing they don't know about",
            "Other",
          ],
        },
        {
          id: "proposalHidingPlan",
          label: "Where should I hide / position myself to stay invisible?",
          type: "textarea",
          required: true,
        },
        {
          id: "proposalSignal",
          label: "Signal you'll give that the moment is about to happen",
          type: "textarea",
          required: true,
          placeholder: "e.g. take off my hat, turn to face them, drop to one knee…",
        },
        {
          id: "proposalAccomplices",
          label: "Anyone else in on it?",
          type: "textarea",
          placeholder: "Witnesses, family hiding nearby, restaurant staff, etc.",
        },
        {
          id: "proposalAfterPlan",
          label:
            "Plan for the portrait session right after: same spot, or move somewhere?",
          type: "textarea",
          required: true,
        },
        {
          id: "proposalRingDetails",
          label: "Ring details / heirloom story to capture (optional)",
          type: "textarea",
        },
        {
          id: "proposalBackupPlan",
          label: "Backup plan if weather doesn't cooperate",
          type: "textarea",
          required: true,
        },
      ],
    },
    {
      title: "Session planning",
      description:
        "The basics for an engagement, anniversary, or non-proposal couples session.",
      showIf: { id: "package", notEquals: "Surprise Proposal" },
      fields: [
        {
          id: "sessionPurpose",
          label: "What's the session for?",
          type: "radio",
          required: true,
          options: [
            "Engagement",
            "Anniversary",
            "Just because",
            "Save-the-date",
            "Other",
          ],
        },
        {
          id: "preferredDateWindow",
          label: "Preferred date window",
          type: "text",
          required: true,
          placeholder: "e.g. mid-October, any weekend in May",
        },
        {
          id: "timeOfDay",
          label: "Time of day preference",
          type: "radio",
          required: true,
          options: [
            "Golden hour (sunset)",
            "Blue hour (just after sunset)",
            "Daytime",
            "Soft morning light (6–9am)",
            "No preference",
          ],
        },
        {
          id: "locationIdeas",
          label: "Locations you've been thinking about",
          type: "textarea",
          help: "DC monuments, Rock Creek, Annapolis, Old Town, Brookside Gardens, your favorite coffee shop. Anything goes.",
        },
        {
          id: "outfitCount",
          label: "How many outfits are you planning?",
          type: "radio",
          options: ["1 outfit", "2 outfits", "Not sure yet"],
          showIf: { id: "package", notEquals: "Essentials" },
          help: "Essentials is a single-look session. For multiple outfits, take a look at Premium.",
        },
        {
          id: "outfitIdeas",
          label: "Outfit ideas / colors you're considering",
          type: "textarea",
          placeholder: "Neutral colors, pastels, earth tones, etc.",
        },
        {
          id: "propsPetsDetails",
          label: "Props, pets, or details you'd like included",
          type: "textarea",
          placeholder: "Dog, vintage car, picnic, ring box, save-the-date sign…",
        },
        {
          id: "vibeReferences",
          label: "Vibe references (Instagram links, Pinterest board, etc.)",
          type: "textarea",
        },
        {
          id: "inspirationFiles",
          label: "Upload inspiration photos (optional)",
          type: "file",
          help: "Mood-board images, outfit shots, or specific poses you've been saving. Images and PDFs, up to 10 files.",
        },
        {
          id: "nervousAbout",
          label:
            "Anything off-limits or making you nervous about being photographed?",
          type: "textarea",
          help: "The more honest you are here, the better I can pace the session.",
        },
      ],
    },
    {
      title: "Wedding context",
      description:
        "If this session is part of a wedding booking, a few details help me line everything up.",
      showIf: { id: "package", equals: "Premium" },
      fields: [
        {
          id: "partOfWeddingBooking",
          booking: true,
          label: "Are you booking this as part of a wedding package?",
          type: "radio",
          options: ["Yes", "No", "Considering"],
        },
        {
          id: "weddingDate",
          label: "Wedding date (if known)",
          type: "date",
        },
        {
          id: "weddingVenueCity",
          label: "Wedding city / venue (if known)",
          type: "text",
        },
        {
          id: "saveTheDateDeadline",
          label:
            "Any save-the-date or invitation deadlines this session needs to feed?",
          type: "textarea",
        },
      ],
    },
    {
      title: "Anything else",
      fields: [
        {
          id: "anythingElse",
          label: "Anything else I should know?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Family Portraits — branches on package size (Premium gets the extras)
// ----------------------------------------------------------------------------

const familyPortraitsQuestionnaire: Questionnaire = {
  slug: "family-portraits",
  title: "Family portrait questionnaire",
  intro:
    "A few questions so the session feels like your family and not a stiff formal portrait. Tell me who's coming, how they show up, and what you'd actually want printed afterward.",
  audience: "Booked and prospective family portrait clients",
  estimatedMinutes: 7,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "Your family",
      fields: [
        {
          id: "adultCount",
          label: "Number of adults",
          type: "number",
          required: true,
        },
        {
          id: "kidCount",
          label: "Number of kids",
          type: "number",
          required: true,
        },
        {
          id: "youngKidAges",
          label: "Ages of any kids under 10",
          type: "text",
          placeholder: "e.g. 2, 4, 7",
          help: "Helps me plan the pacing and the bribes (snacks).",
        },
        {
          id: "accessibilityNotes",
          label:
            "Anyone with mobility, sensory, or pacing considerations I should plan around?",
          type: "textarea",
        },
        {
          id: "pets",
          label: "Will any pets be joining?",
          type: "radio",
          options: ["Yes", "No", "Maybe"],
        },
        {
          id: "petDetails",
          label: "Pet details (name, size, temperament around strangers)",
          type: "textarea",
          showIf: { id: "pets", equalsAny: ["Yes", "Maybe"] },
        },
      ],
    },
    {
      title: "Extended family heads-up",
      description:
        "Premium covers larger groups (up to 15) across multiple looks and locations. These questions help me prep for that scale.",
      showIf: { id: "package", equals: "Premium" },
      fields: [
        {
          id: "totalHeadcount",
          label: "Total headcount expected",
          type: "number",
          required: true,
        },
        {
          id: "travelingFamily",
          label: "Are any family members traveling in for this?",
          type: "radio",
          options: YES_NO,
        },
        {
          id: "lastMinuteAdditions",
          label: "Last-minute additions likely?",
          type: "radio",
          options: YES_NO,
        },
        {
          id: "groupCombos",
          label: "Group combos you definitely want",
          type: "textarea",
          required: true,
          placeholder:
            "e.g. all four grandkids with grandma, just the cousins, original five siblings…",
          help: "List the specific combinations you want me to prioritize so we don't miss them.",
        },
      ],
    },
    {
      title: "Wardrobe & looks",
      fields: [
        {
          id: "outfitPalette",
          label: "Outfit color palette / coordination plan",
          type: "textarea",
          placeholder:
            "e.g. earth tones, white and denim, holiday reds, or 'still figuring it out'.",
        },
        {
          id: "outfitChanges",
          label: "Number of outfit changes",
          type: "radio",
          options: ["1 outfit", "2 outfits"],
          showIf: { id: "package", equals: "Premium" },
          help: "Premium is the only tier with two looks built in. Signature and Mini are single-outfit sessions.",
        },
        outfitOpinion({ options: ["Yes please", "I've got it handled"] }),
        {
          id: "inspirationFiles",
          label: "Upload outfit inspiration (optional)",
          type: "file",
          showIf: { id: "package", equals: "Premium" },
          help: "Outfit photos, color palettes, or family-portrait references you love. Images and PDFs, up to 10 files.",
        },
        {
          id: "wardrobeNervousAbout",
          label: "Anything you're nervous about wearing?",
          type: "textarea",
        },
      ],
    },
    {
      title: "Location & vibe",
      fields: [
        {
          id: "vibe",
          label: "Vibe",
          type: "radio",
          required: true,
          options: [
            "Documentary candid",
            "Posed and polished",
            "Mostly candid with a few group shots",
            "Bring on the chaos",
            "Not sure, open to ideas",
          ],
        },
        {
          id: "indoorOutdoor",
          label: "Indoor or outdoor preference",
          type: "radio",
          options: ["Outdoor", "Indoor", "Mix of both", "No preference"],
        },
        {
          id: "locationIdeas",
          label: "Locations you've been considering",
          type: "textarea",
          placeholder:
            "Park, monument, your home, grandma's backyard, your favorite trail…",
        },
        {
          id: "secondLocation",
          label: "Second location",
          type: "textarea",
          showIf: { id: "package", equals: "Premium" },
          help: "Premium covers 1–2 locations. Tell me about the second one if you have one in mind.",
        },
        {
          id: "timeOfDay",
          label: "Time of day preference",
          type: "radio",
          options: ["Golden hour (sunset)", "Daytime", "Morning light", "No preference"],
        },
      ],
    },
    {
      title: "Logistics",
      fields: [
        {
          id: "preferredDateWindow",
          label: "Preferred date window",
          type: "text",
          required: true,
        },
        {
          id: "backupPlan",
          label: "Backup date / weather plan",
          type: "textarea",
        },
        {
          id: "offLimits",
          sharing: true,
          label: "Anything off-limits?",
          type: "textarea",
          placeholder:
            "Faces I shouldn't post on social, family members who don't want to be in photos, etc.",
        },
        {
          id: "endUse",
          label: "What will you use the photos for?",
          type: "checkbox",
          options: [
            "Holiday cards",
            "Wall art / prints",
            "Annual update",
            "Social media",
            "Other",
          ],
        },
      ],
    },
    {
      title: "Anything else",
      fields: [
        {
          id: "anythingElse",
          label: "Anything else I should know?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Brand & Commercial — branches wildly different scopes per package
// ----------------------------------------------------------------------------

const brandCommercialQuestionnaire: Questionnaire = {
  slug: "brand-commercial",
  title: "Brand & commercial shoot questionnaire",
  intro:
    "A planning brief so we hit the ground running. Tell me about your brand, where the photos will live, and the specific scope of this shoot. I'll build the shot list around your answers.",
  audience: "Booked and prospective brand / commercial clients",
  estimatedMinutes: 9,
  sections: [
    yourDetailsSection,
    bookingStatusSection(),
    {
      title: "About the brand",
      fields: [
        {
          id: "brandName",
          label: "Business / brand name",
          type: "text",
          required: true,
        },
        {
          id: "brandWebsite",
          label: "Website",
          type: "text",
          placeholder: "https://",
        },
        {
          id: "brandInstagram",
          label: "Instagram handle",
          type: "text",
          placeholder: "@yourbrand",
        },
        {
          id: "brandOneLiner",
          label: "One-line description of what you do",
          type: "text",
          required: true,
        },
        {
          id: "brandAge",
          label: "How long have you been operating?",
          type: "text",
        },
        {
          id: "workedTogetherBefore",
          label: "Have we worked together before?",
          type: "radio",
          options: YES_NO,
        },
        {
          id: "inspirationFiles",
          label: "Upload brand references, logos, or product shots (optional)",
          type: "file",
          help: "Logo files, existing brand imagery, competitor references, mood boards, or product shots I should study before the shoot. Images and PDFs, up to 10 files.",
        },
      ],
    },
    {
      title: "Where the photos will live",
      description: "Pick everything that applies. It shapes the aspect ratios and edit style.",
      fields: [
        {
          id: "endUse",
          label: "End use",
          type: "checkbox",
          required: true,
          options: [
            "Instagram feed",
            "Instagram stories / reels",
            "Website hero / banners",
            "Product listings (your site / Etsy / Amazon)",
            "Email marketing",
            "Print collateral (flyers, leasing decks, menus)",
            "Press / media kit",
            "Internal use only",
            "Other",
          ],
        },
        {
          id: "endUseOther",
          label: "Tell me more about the 'other' use",
          type: "text",
          showIf: { id: "endUse", equalsAny: ["Other"] },
        },
      ],
    },
    {
      title: "Class / workshop details",
      description:
        "Coverage of a fitness, yoga, or workshop session: instructor, participants, branded space.",
      showIf: {
        id: "package",
        equalsAny: ["Class / Workshop Shoot", "Brand Half-Day"],
      },
      fields: [
        {
          id: "classType",
          label: "Class type",
          type: "radio",
          required: true,
          options: [
            "Yoga",
            "Pilates",
            "HIIT / strength",
            "Dance",
            "Cooking",
            "Workshop",
            "Other",
          ],
        },
        {
          id: "classVenue",
          label: "Studio / venue address",
          type: "textarea",
          required: true,
        },
        {
          id: "classInstructors",
          label: "Instructor name(s)",
          type: "textarea",
          required: true,
        },
        {
          id: "classCount",
          label: "Number of classes to cover",
          type: "number",
          help: "Relevant for Brand Half-Day. Class / Workshop is a single session.",
        },
        {
          id: "classSize",
          label: "Expected class size per session",
          type: "number",
        },
        {
          id: "participantsBriefed",
          label: "Are participants briefed about being photographed?",
          type: "radio",
          required: true,
          options: ["Yes", "No", "I'll handle it before the shoot"],
        },
        {
          id: "modelReleases",
          label: "Model releases needed for participants?",
          type: "radio",
          options: ["Yes", "No", "I'll provide my own"],
        },
        {
          id: "classMoments",
          label: "Specific moments / poses to capture",
          type: "textarea",
          placeholder:
            "e.g. the partner stretch, savasana wide shot, instructor hands-on adjustment…",
        },
        {
          id: "instructorPortraits",
          label:
            "Should I include instructor portrait coverage in the same block?",
          type: "radio",
          options: YES_NO,
        },
      ],
    },
    {
      title: "Product / lifestyle details",
      description:
        "Flatlay or in-context product photography for catalog, marketing, or content series.",
      showIf: {
        id: "package",
        equalsAny: ["Product / Lifestyle", "Brand Half-Day"],
      },
      fields: [
        {
          id: "skuCount",
          label: "Number of SKUs to shoot",
          type: "number",
          required: true,
          ...pricedHelp(
            (listed) =>
              `Product / Lifestyle covers up to 15 SKUs. Additional SKUs are ${listed("brand-commercial", "Additional product SKUs (per 5)").price} per 5.`,
          ),
        },
        {
          id: "styleMix",
          label: "Style mix",
          type: "radio",
          required: true,
          options: [
            "All flatlay",
            "All in-context lifestyle",
            "Mix of both",
          ],
        },
        {
          id: "artDirection",
          label: "Will you be on set to art-direct?",
          type: "radio",
          options: ["Yes", "No", "Sending a stylist"],
        },
        {
          id: "stylingMaterials",
          label: "What props or styling materials are you bringing?",
          type: "textarea",
        },
        {
          id: "backgroundPref",
          label: "Background preferences",
          type: "checkbox",
          options: [
            "White seamless",
            "Wood",
            "Linen",
            "Colored seamless",
            "On-location",
            "Multiple backgrounds",
          ],
        },
        {
          id: "colorPalette",
          label: "Color palette / mood references",
          type: "textarea",
        },
        {
          id: "modelsInFrame",
          label: "Models or hands needed in frame?",
          type: "radio",
          options: YES_NO,
        },
        {
          id: "aspectRatios",
          label: "Final aspect ratios needed",
          type: "checkbox",
          options: [
            "1:1 square",
            "4:5 portrait",
            "9:16 vertical",
            "16:9 landscape",
            "3:2 standard",
          ],
        },
      ],
    },
    {
      title: "Storefront / instructor mini",
      description:
        "Brand Mini is a focused 45-minute session: one location, one deliverable.",
      showIf: { id: "package", equals: "Brand Mini" },
      fields: [
        {
          id: "miniWhat",
          label: "What are we shooting?",
          type: "radio",
          required: true,
          options: [
            "Instructor portrait",
            "Storefront promo",
            "Single-product feature",
            "New menu item",
            "Other",
          ],
        },
        {
          id: "miniLocation",
          label: "Location address",
          type: "textarea",
          required: true,
        },
        {
          id: "miniWardrobe",
          label: "Wardrobe / styling plan",
          type: "textarea",
        },
        {
          id: "miniHeroDeliverable",
          label: "The single deliverable you most need",
          type: "text",
          required: true,
          help: "If we only nail one shot, what is it?",
        },
      ],
    },
    {
      title: "Brand half-day planning",
      description:
        "The 4-hour scope needs a real run of show, so let's plan it.",
      showIf: { id: "package", equals: "Brand Half-Day" },
      fields: [
        {
          id: "runOfShow",
          label: "Rough hour-by-hour plan",
          type: "textarea",
          required: true,
          placeholder:
            "9-10am: studio hero shots\n10-11am: instructor portraits\n11-12pm: class action\n12-1pm: detail / product flatlays",
        },
        {
          id: "halfDayLocations",
          label: "Locations you'll need me at",
          type: "textarea",
          placeholder: "Single studio, or multiple stops? List addresses.",
        },
        {
          id: "sameDaySocialSelects",
          label: "Same-day social selects needed?",
          type: "radio",
          options: YES_NO,
          help: "Brand Half-Day includes up to 15 same-day selects.",
        },
        {
          id: "verticalReelsAddon",
          booking: true,
          label: "Interested in the vertical reels / BTS clips add-on?",
          type: "radio",
          options: ["Yes", "No", "Maybe"],
        },
      ],
    },
    {
      title: "Deadline & deliverables",
      fields: [
        {
          id: "finalDeadline",
          label: "When do you need final photos by?",
          type: "date",
          required: true,
        },
        {
          id: "rushGallery",
          booking: true,
          label: "Interested in the 24-hour rush gallery add-on?",
          type: "radio",
          options: ["Yes", "No", "Maybe"],
        },
        {
          id: "fileFormats",
          label: "File formats needed",
          type: "radio",
          options: ["Web only", "Print only", "Both web and print"],
        },
        {
          id: "recurringPotential",
          label: "Recurring schedule potential",
          type: "radio",
          options: [
            "One-off",
            "Monthly",
            "Quarterly",
            "Ongoing",
          ],
          help: "Recurring schedules qualify for a discounted retainer rate.",
        },
      ],
    },
    {
      title: "Anything else",
      fields: [
        {
          id: "brandGuidelines",
          label: "Brand guidelines URL (optional)",
          type: "text",
        },
        {
          id: "anythingElse",
          label: "Anything else I should know?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Wedding-films questionnaire — parallel to the weddings questionnaire,
// scoped to video-specific concerns (lead-role preference, ceremony
// audio setup, drone permissions, pre-wedding interview prep, music
// selections). Hybrid-tier couples typically fill both this and the
// weddings questionnaire; the success-screen cross-prefill button
// round-trips the shared fields (names, date, contact) so they don't
// retype the basics.
//
// Field IDs shared with weddingQuestionnaire round-trip via cross-prefill so a
// hybrid couple filling both forms never retypes them: the contact basics
// (`fullName`, `email`, `phone`, `instagram`, `partnerFullName`,
// `partnerPronouns`, `bookingStatus`, `eventDate`), the ceremony block
// (`ceremonyType`, `expectedCeremonyLength`, `culturalElements`,
// `ceremonyStartTime`, `gettingReadyTime`), and `anythingElse`. Keep these IDs
// in sync with weddingQuestionnaire and with SHARED_FIELDS in
// `QuestionnaireForm`. `package` is excluded on purpose (the photo and film
// tiers don't share names); venue stays separate too, since this form has one
// venue while the photo form splits ceremony + reception.
// ----------------------------------------------------------------------------

const HYBRID_TIERS = [
  "Documentary",
  "Story Film",
  "Cinematic",
  "Signature Film",
];
const SOLO_TIERS = [
  "Solo Ceremony Film",
  "Solo Hybrid",
  "Solo Story Film",
];
const TIERS_WITH_INTERVIEWS = ["Story Film", "Cinematic", "Signature Film"];
const TIERS_WITH_ENGAGEMENT_BROLL = ["Story Film", "Cinematic"];
const TIERS_WITH_DRONE = ["Cinematic", "Signature Film"];

const weddingFilmsQuestionnaire: Questionnaire = {
  slug: "wedding-films",
  title: "Wedding films planning questionnaire",
  intro:
    "Welcome! This is the questionnaire I send to every booked wedding-films couple. It's how I learn the day inside and out, so I show up ready to film. Hybrid couples (photo + video) fill this alongside the photo questionnaire; on the last screen I'll offer a one-click jump to the other side with your basics already filled in. Take your time. Answers autosave in your browser.",
  audience: "Booked and prospective wedding-films couples",
  estimatedMinutes: 20,
  sections: [
    yourDetailsSection,
    {
      title: "About the two of you",
      fields: [
        {
          id: "partnerFullName",
          label: "Your partner's full name",
          type: "text",
          required: true,
        },
        {
          id: "partnerPronouns",
          label: "Pronouns (yours and your partner's, optional)",
          type: "text",
          placeholder: "e.g. she/her & they/them",
        },
      ],
    },
    bookingStatusSection(),
    {
      title: "Lead-role preference",
      description:
        "I plan each booking around your priorities. Tell me which way you're leaning and we'll settle it on our consult. Skip this if you've booked a Solo tier, since I lead those myself.",
      showIf: { id: "package", notEqualsAny: SOLO_TIERS },
      fields: [
        {
          id: "leadRolePreference",
          label: "Who should lead photo vs. video on the day?",
          type: "radio",
          required: true,
          options: [
            "Photo led: I bring a partner videographer to cover film",
            "Video led: I bring a partner photographer to cover photo",
            "Defer to your recommendation on the consult call",
          ],
        },
      ],
    },
    {
      title: "The day",
      description:
        "Logistics that drive scheduling, camera positions, and the multi-cam ceremony cut length.",
      fields: [
        {
          id: "venueName",
          label: "Venue name",
          type: "text",
          required: true,
        },
        {
          id: "venueAddress",
          label: "Venue address",
          type: "textarea",
          required: true,
        },
        {
          id: "gettingReadyTime",
          label: "What time do you start getting ready?",
          type: "time",
        },
        {
          id: "ceremonyStartTime",
          label: "Ceremony start time",
          type: "time",
          required: true,
        },
        {
          id: "receptionEnd",
          label: "Reception end time",
          type: "time",
        },
        {
          id: "ceremonyType",
          label: "Ceremony type",
          type: "radio",
          required: true,
          options: [
            "Religious",
            "Civil",
            "Cultural",
            "Hybrid (religious + cultural / civil)",
            "Other",
          ],
        },
        {
          id: "expectedCeremonyLength",
          label: "Expected ceremony length",
          type: "radio",
          help:
            "Drives the multi-cam ceremony cut length. An honest estimate is fine. We'll cover whatever the day actually runs.",
          options: [
            "Short: under 30 minutes (courthouse, civil)",
            "Standard: 30–45 minutes",
            "Full: 45 minutes to an hour",
            "Extended: over an hour (full Mass, multilingual, cultural)",
          ],
        },
      ],
    },
    {
      title: "Cultural and multilingual elements",
      description:
        "Anything in the ceremony or reception that affects runtime, camera positions, or audio coverage. The weddings I love working on most are the ones where these traditions are central, so tell me what matters.",
      fields: [
        {
          id: "culturalElements",
          label:
            "Cultural traditions, religious sacraments, or multilingual readings to plan around",
          type: "textarea",
          help:
            "E.g. Communion, multilingual vows, lasso ceremony, tea ceremony, baraat, garba, jumping the broom, etc.",
        },
      ],
    },
    {
      title: "Audio setup",
      description:
        "Audio is the soul of a wedding film. The more I know up front, the cleaner the final mix.",
      fields: [
        {
          id: "audioSetup",
          label: "Which audio sources will be available on the day?",
          type: "checkbox",
          options: [
            "Officiant available for a lapel mic",
            "Groom / partner available for a lapel mic",
            "DJ provides a board feed for reception speeches",
            "Live band performing (will need a separate mic plan)",
            "Acoustic ceremony only (no amplification)",
            "Outdoor ceremony (wind / ambient noise considerations)",
          ],
        },
        {
          id: "audioNotes",
          label: "Anything else about audio at the venue?",
          type: "textarea",
          placeholder:
            "Echo / reverb concerns, venue mic restrictions, prior couples' audio gotchas, etc.",
        },
      ],
    },
    {
      title: "Drone footage",
      description:
        "Drone establishing shots are included at Cinematic and Signature when conditions allow. Verify with your venue ahead of time. Many DMV-area venues restrict drones, and the FAA gates anything within 5 miles of an airport without a waiver.",
      showIf: { id: "package", equalsAny: TIERS_WITH_DRONE },
      fields: [
        {
          id: "droneAllowed",
          label: "Does your venue allow drone use?",
          type: "radio",
          options: [
            "Yes, venue confirmed in writing",
            "Yes, verbal confirmation, will follow up before the day",
            "No, venue or local ordinance restricts",
            "Not sure yet, will verify",
          ],
        },
      ],
    },
    {
      title: "Reception structure",
      description:
        "Speakers, dances, and any custom moments. Order matters. I plan multi-cam coverage around the run-of-show.",
      fields: [
        {
          id: "speakers",
          label: "Speakers and rough order",
          type: "textarea",
          placeholder:
            "e.g. 1) Best man: toast, 2) Maid of honor: toast, 3) Father of the bride: speech, 4) Couple: thank-you",
        },
        {
          id: "danceOrder",
          label: "Dance order",
          type: "textarea",
          placeholder:
            "First dance, parent dances (mother-son, father-daughter), anniversary dance, etc.",
        },
        {
          id: "specialReceptionElements",
          label:
            "Other special reception moments to capture",
          type: "textarea",
          placeholder:
            "Cake cutting, bouquet toss, late-night sparkler exit, surprise performances, anniversary dance, etc.",
        },
      ],
    },
    {
      title: "Pre-wedding interview prep",
      description:
        "The interview is what turns a music montage into a documentary. We'll sit down for ~30–45 min in a quiet space ahead of the day; the audio cuts in as voiceover under highlight footage. Use the prompts below to start gathering your thoughts. Bullet points are fine; no need for polished answers.",
      showIf: { id: "package", equalsAny: TIERS_WITH_INTERVIEWS },
      fields: [
        {
          id: "howWeMet",
          label: "How did you two meet?",
          type: "textarea",
        },
        {
          id: "proposalStory",
          label: "Tell me about the proposal",
          type: "textarea",
        },
        {
          id: "filmMessage",
          label:
            "What do you want said in the film that the day-of moments alone can't carry?",
          type: "textarea",
          help:
            "Things you want preserved for your future selves to hear. Specific stories beat abstractions.",
        },
        {
          id: "bridalPartyInterview",
          label:
            "Anyone in the bridal party you'd love to sit down with?",
          type: "textarea",
          showIf: { id: "package", equalsAny: ["Cinematic", "Signature Film"] },
          help:
            "Cinematic and Signature include bridal-party sit-down interviews. Names + relationship, plus any prompts you'd love them asked.",
        },
        {
          id: "interviewSchedulingPreference",
          label: "Scheduling preferences for the sit-down session",
          type: "textarea",
          placeholder:
            "Date range, preferred location (home or another quiet space), time of day.",
        },
      ],
    },
    {
      title: "Music and tone",
      description:
        "Music drives the highlight's emotional arc. I choose and license the tracks, and your input shapes the direction.",
      fields: [
        {
          id: "musicLove",
          label:
            "Songs or artists you'd love to hear in the highlight",
          type: "textarea",
          help:
            "Note: copyrighted commercial tracks usually can't be licensed for online distribution at our budget. We'll find similar-feel music from licensing-friendly catalogs. But knowing what moves you helps me direct the search.",
        },
        {
          id: "musicAvoid",
          label: "Songs or genres to avoid",
          type: "textarea",
        },
        {
          id: "vibe",
          label:
            "Three words that describe the feeling you want the film to leave",
          type: "text",
          placeholder: "e.g. cinematic, intimate, joyful",
        },
      ],
    },
    {
      title: "Engagement session b-roll",
      description:
        `Cinematic includes engagement-session b-roll capture; Story Film offers it as a ${listedPrice("wedding-films", "Engagement session b-roll capture").price} add-on. Cutaways from the engagement session intercut beautifully under interview voiceover.`,
      showIf: { id: "package", equalsAny: TIERS_WITH_ENGAGEMENT_BROLL },
      fields: [
        {
          id: "engagementSessionDate",
          label:
            "Engagement session date (if scheduled)",
          type: "date",
        },
        {
          id: "engagementBRoll",
          label:
            "Want b-roll captured during the engagement session?",
          type: "radio",
          options: [
            "Yes, bring a video body to the engagement session",
            "No, keep the engagement session photo-only",
            "Discuss on the consult call",
          ],
        },
      ],
    },
    {
      title: "Live-stream coverage",
      description:
        "If you've added the live-stream a la carte, a few details to lock the setup ahead of the day.",
      showIf: { id: "package", equalsAny: HYBRID_TIERS },
      fields: [
        {
          id: "liveStreamPlanned",
          label:
            "Are you planning to add the ceremony live-stream a la carte?",
          type: "radio",
          options: ["Yes", "No", "Considering it"],
        },
        {
          id: "liveStreamHeadcount",
          label:
            "Roughly how many remote viewers + locations?",
          type: "textarea",
          showIf: { id: "liveStreamPlanned", equals: "Yes" },
          placeholder:
            "e.g. ~30 viewers across grandparents in Spain, an aunt in Tokyo, a college friend in Australia.",
        },
        {
          id: "liveStreamWifiCheck",
          label: "Has the venue confirmed Wi-Fi reliability?",
          type: "radio",
          showIf: { id: "liveStreamPlanned", equals: "Yes" },
          options: [
            "Yes, confirmed adequate bandwidth",
            "Not yet, will verify",
            "No Wi-Fi at the venue (we'll need a hotspot)",
          ],
        },
      ],
    },
    {
      title: "Sharing and delivery",
      description:
        "How you'd like the final film handled.",
      fields: [
        {
          id: "sharingIntent",
          label:
            "How will you share the film?",
          type: "radio",
          options: [
            "Publicly (social, YouTube, blog): license music accordingly",
            "Privately only (family + close friends)",
            "Discuss case-by-case",
          ],
        },
        {
          id: "rawFootageDelivery",
          booking: true,
          label: "Want raw footage delivery?",
          type: "radio",
          ...pricedHelp(
            (listed) =>
              `Available as a ${listed("wedding-films", "Raw footage delivery").price} a la carte; free with paid-in-full at signing.`,
          ),
          options: [
            "Yes, already in my package or I want to add it",
            "No, the highlight + multi-cam cuts are enough",
            "Discuss",
          ],
        },
      ],
    },
    {
      title: "Vendor coordination",
      description:
        "Other vendors I might need to pre-coordinate with.",
      fields: [
        {
          id: "separatePhotographer",
          label:
            "Did you book a separate photographer for the day?",
          type: "textarea",
          showIf: { id: "package", equalsAny: SOLO_TIERS },
          placeholder:
            "Photographer name + contact, plus anything you'd like me to coordinate with them on.",
        },
        {
          id: "plannerInfo",
          label: "Wedding planner / coordinator contact",
          type: "textarea",
          placeholder: "Name + email + phone",
        },
        {
          id: "venueCoordinatorInfo",
          label: "Venue day-of contact",
          type: "textarea",
          placeholder: "Name + email + phone",
        },
      ],
    },
    {
      title: "Anything else",
      description:
        "Anything I should know that wasn't in any of the boxes above.",
      fields: [
        {
          id: "anythingElse",
          label: "Anything else?",
          type: "textarea",
        },
      ],
    },
  ],
};

// ----------------------------------------------------------------------------
// Registry
// ----------------------------------------------------------------------------

export const QUESTIONNAIRES: Partial<Record<ServiceSlug, Questionnaire>> = {
  "weddings": weddingQuestionnaire,
  "wedding-films": weddingFilmsQuestionnaire,
  "engagements-couples": engagementsCouplesQuestionnaire,
  "cultural-milestones": culturalMilestonesQuestionnaire,
  "family-portraits": familyPortraitsQuestionnaire,
  "family-celebrations": familyCelebrationsQuestionnaire,
  "corporate-community-events": corporateEventsQuestionnaire,
  "brand-commercial": brandCommercialQuestionnaire,
  "concerts-performances": concertsPerformancesQuestionnaire,
  "maternity": maternityQuestionnaire,
  "newborn": newbornQuestionnaire,
  "portraiture": portraitureQuestionnaire,
  "graduation": graduationQuestionnaire,
  "corporate-headshots": corporateHeadshotsQuestionnaire,
};

// ----------------------------------------------------------------------------
// Bundles — services a single client commonly books together. The same groups
// drive the in-form "related sessions" prompt (injected by getQuestionnaire)
// and the post-submission cross-prefill offer (questionnaire-bundles.ts).
// ----------------------------------------------------------------------------

export const QUESTIONNAIRE_BUNDLES: string[][] = [
  // A couple's wedding coverage.
  ["weddings", "wedding-films", "engagements-couples"],
  // A growing family across the first year(s).
  ["maternity", "newborn", "family-portraits", "family-celebrations"],
];

// Sibling slugs that share a bundle with `slug` and have their own
// questionnaire. Existence is checked against the raw QUESTIONNAIRES map — NOT
// getQuestionnaire — so this stays safe to call from inside getQuestionnaire's
// bundle-section injection without recursing.
export function bundleSiblings(slug: string): string[] {
  const siblings = new Set<string>();
  for (const group of QUESTIONNAIRE_BUNDLES) {
    if (!group.includes(slug)) continue;
    for (const other of group) {
      if (other !== slug && QUESTIONNAIRES[other as ServiceSlug]) {
        siblings.add(other);
      }
    }
  }
  return [...siblings];
}

// A standardized "want to pair this with a related session?" section, generated
// from the bundle group so every applicable questionnaire asks it identically.
// Returns null when the service has no questionnaire-backed siblings.
function buildBundleInterestSection(slug: string): Section | null {
  const sibs = bundleSiblings(slug);
  if (sibs.length === 0) return null;
  const options = sibs.map(
    (s) => services.find((svc) => svc.slug === s)?.title ?? s,
  );
  return {
    title: "Related sessions",
    description:
      "Many clients pair these sessions together. Ticking a box just tells me to include it in your quote. It's not a commitment.",
    fields: [
      {
        id: "bundleInterest",
        booking: true,
        label: "Interested in adding any of these?",
        type: "checkbox",
        options,
        help: "Optional. Leave unticked if it's just this session for now.",
      },
    ],
  };
}

export function getQuestionnaire(slug: string): Questionnaire | undefined {
  // Own keys only, so "constructor" or "__proto__" is an unknown service.
  if (!Object.hasOwn(QUESTIONNAIRES, slug)) return undefined;
  const base = QUESTIONNAIRES[slug as ServiceSlug];
  if (!base) return undefined;
  const bundleSection = buildBundleInterestSection(slug);
  return bundleSection
    ? { ...base, sections: [...base.sections, bundleSection] }
    : base;
}

// A question as the form asks it: one about one of the couple goes by their
// first name once it's typed, unless the two share it.
export function askedField(field: Field, answers: Record<string, unknown>): Field {
  if (!field.named) return field;
  const typed = (id: CoupleName) => firstName(typeof answers[id] === "string" ? (answers[id] as string) : undefined);
  const [name, other] =
    field.named.by === "fullName"
      ? [typed("fullName"), typed("partnerFullName")]
      : [typed("partnerFullName"), typed("fullName")];
  if (!name || name.toLowerCase() === other?.toLowerCase()) return field;
  return { ...field, label: `${name}'s ${field.named.what}` };
}

// What an answer is called wherever it's read back (the alert, the project
// page, the portal, the AI's digest).
export const answerLabel = (field: Field): string => field.readAs ?? field.label;

// The same for an answer no form lists as a question of its own: the detail
// beside how they found Julian (ReferralField), and a question no longer
// asked.
const UNLISTED_ANSWERS = new Map([
  ["referralOther", "More on how you found me"],
  ["secondShooter", "Adding the second-shooter add-on for broader coverage of a large group?"],
]);

export const unlistedAnswerLabel = (key: string): string => UNLISTED_ANSWERS.get(key) ?? key;

// The form as a project created then shows it: with the prices it began under
// in its help lines (src/lib/price-history.ts). The lines it doesn't show come
// off, since the whole form goes into the page's source.
export function formAtPrices(q: Questionnaire, createdAt: string | undefined): Questionnaire {
  const earlier = keepsEarlierPrices(createdAt);
  const fieldAt = ({ earlierHelp, ...field }: Field): Field =>
    earlier && earlierHelp ? { ...field, help: earlierHelp } : field;
  return { ...q, sections: q.sections.map((s) => ({ ...s, fields: s.fields.map(fieldAt) })) };
}

export function listQuestionnaires(): Questionnaire[] {
  // Resolve through getQuestionnaire so the index reflects the injected bundle
  // section (section counts match what the form actually renders).
  return (Object.keys(QUESTIONNAIRES) as ServiceSlug[])
    .map((slug) => getQuestionnaire(slug))
    .filter((q): q is Questionnaire => !!q);
}

// Resolve a "package" type field's options at runtime by reading the matching
// service's package list. Adds a "Still deciding" option for prospects.
export function resolvePackageOptions(slug: string): string[] {
  const svc = services.find((s) => s.slug === slug);
  if (!svc) return ["Still deciding"];
  return [...svc.packages.map((p) => p.name), "Still deciding"];
}

// ----------------------------------------------------------------------------
// Visibility evaluation
// ----------------------------------------------------------------------------

// Single source of truth for showIf semantics — used by the form component
// (client) and the /api/questionnaire route (server) so visibility logic can't
// drift between rendering and validation.
export function evaluateShowIf(
  clause: ShowIfClause | undefined,
  state: Record<string, string | string[] | undefined>,
): boolean {
  if (!clause) return true;
  const v = state[clause.id];
  const matches = (target: string): boolean => {
    if (v === undefined) return false;
    return Array.isArray(v) ? v.includes(target) : v === target;
  };
  if (clause.equals !== undefined) return matches(clause.equals);
  if (clause.equalsAny !== undefined) return clause.equalsAny.some(matches);
  if (clause.notEquals !== undefined) {
    if (v === undefined || v === "") return true;
    return !matches(clause.notEquals);
  }
  if (clause.notEqualsAny !== undefined) {
    if (v === undefined || v === "") return true;
    return !clause.notEqualsAny.some(matches);
  }
  return true;
}

// Returns the sections that should currently be shown given the form state.
export function visibleSectionsFor(
  q: Questionnaire,
  state: Record<string, string | string[] | undefined>,
): Section[] {
  return q.sections.filter((s) => evaluateShowIf(s.showIf, state));
}

// ----------------------------------------------------------------------------
// Answers
// ----------------------------------------------------------------------------

// One uploaded file in a file field's answer. The field's value is these as a
// JSON-encoded string, so it fits the string | string[] answer type.
export type UploadedFile = { url: string; name: string; size?: number };

// The files in a file field's value: [] for anything that isn't a JSON array,
// and entries without a string url and name are dropped.
export function parseFiles(v: unknown): UploadedFile[] {
  if (typeof v !== "string" || !v) return [];
  try {
    const parsed: unknown = JSON.parse(v);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (f): f is UploadedFile =>
        !!f && typeof f.url === "string" && typeof f.name === "string",
    );
  } catch {
    return [];
  }
}

// Whether an answer counts as unanswered: missing, "", an empty multi-select,
// or a file field with no files (its value can be the string "[]").
export function isAnswerEmpty(type: FieldType, v: unknown): boolean {
  if (v === undefined || v === "") return true;
  if (Array.isArray(v) && v.length === 0) return true;
  if (type === "file") return parseFiles(v).length === 0;
  return false;
}

// The first required question left unanswered, in the order the form shows
// them, among the sections and fields visible for these answers; null when
// every one has an answer. The form's checks, the submit route and the plan
// PDF route all ask this.
export function missingRequired(
  q: Questionnaire,
  answers: Record<string, string | string[] | undefined>,
): { section: Section; field: Field } | null {
  for (const section of visibleSectionsFor(q, answers)) {
    for (const field of section.fields) {
      if (!field.required || !evaluateShowIf(field.showIf, answers)) continue;
      if (isAnswerEmpty(field.type, answers[field.id])) return { section, field };
    }
  }
  return null;
}

// One answer that lists uploaded files, under its field's label (or its key,
// for an answer the questionnaire doesn't declare).
export type FileAnswer = { key: string; label: string; files: UploadedFile[] };

// Every answer that lists uploaded files: each file field of `q` with files,
// whether its section is shown or not, and any other answer whose value reads
// as a list of files. The other answers cover extras, such as a snapshot from
// one service kept on a project of another. The submit check, the file route,
// the answer read-outs and the owner's email all ask this, so they agree on
// what a file is.
export function fileAnswers(
  q: Questionnaire | undefined,
  answers: Record<string, unknown>,
): FileAnswer[] {
  const found: FileAnswer[] = [];
  const seen = new Set<string>();
  for (const section of q?.sections ?? []) {
    for (const field of section.fields) {
      if (seen.has(field.id)) continue;
      seen.add(field.id);
      if (!Object.hasOwn(answers, field.id)) continue;
      const files = parseFiles(answers[field.id]);
      if (files.length > 0) found.push({ key: field.id, label: field.label, files });
    }
  }
  for (const [key, value] of Object.entries(answers)) {
    if (seen.has(key)) continue;
    const files = parseFiles(value);
    if (files.length > 0) found.push({ key, label: key, files });
  }
  return found;
}

const LONGEST_FILE_NAME = 200;

// Whether one entry of a file answer is an upload this form made: a name of 1
// to 200 characters, a size, and an address in the site's own store
// (`storeHost`) under the form's own folder.
function isOwnUpload(entry: unknown, folder: string, storeHost: string | null): boolean {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  const { name, size, url } = entry as Record<string, unknown>;
  return (
    typeof name === "string" &&
    name.length >= 1 &&
    name.length <= LONGEST_FILE_NAME &&
    typeof size === "number" &&
    Number.isFinite(size) &&
    size >= 0 &&
    typeof url === "string" &&
    isProjectFile(url, storeHost, [folder])
  );
}

// The entries of a raw file answer, or null when it isn't a JSON array.
function rawFileList(v: unknown): unknown[] | null {
  if (typeof v !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(v);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// What is wrong with the files in submitted answers, or null when every one is
// this form's own upload. Every file field of `q` that was answered must be a
// JSON list, shown or not, and every entry in it, and in any other answer that
// lists files, must be an upload to questionnaires/<slug>/ in the site's own
// store. The raw value is read, since parseFiles drops bad entries. With no
// store (`storeHost` null) no upload could have happened, so any file is
// refused. The submit route and the plan PDF route both ask this.
export function fileAnswerProblem(
  q: Questionnaire,
  answers: Record<string, unknown>,
  storeHost: string | null,
): string | null {
  const folder = `${QUESTIONNAIRE_UPLOAD_PREFIX}${q.slug}/`;
  const fileFields = new Set<string>();
  for (const section of q.sections) {
    for (const field of section.fields) {
      if (field.type !== "file" || fileFields.has(field.id)) continue;
      fileFields.add(field.id);
      const v = Object.hasOwn(answers, field.id) ? answers[field.id] : undefined;
      if (v === undefined || v === "") continue;
      const entries = rawFileList(v);
      if (!entries) return `${field.label} isn't a list of uploaded files.`;
      if (!entries.every((e) => isOwnUpload(e, folder, storeHost))) {
        return `A file in ${field.label} isn't one of this form's uploads.`;
      }
    }
  }
  for (const answer of fileAnswers(q, answers)) {
    if (fileFields.has(answer.key)) continue;
    const entries = rawFileList(answers[answer.key]) ?? [];
    if (!entries.every((e) => isOwnUpload(e, folder, storeHost))) {
      return `A file in ${answer.label} isn't one of this form's uploads.`;
    }
  }
  return null;
}
