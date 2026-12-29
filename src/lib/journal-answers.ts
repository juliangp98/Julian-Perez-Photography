// Which of a client's answers a journal post may be offered, by form and by the
// question's name, and which of a call's, by its guide. A question that isn't in
// one of the lists is never offered, so a new one stays out until it's put in
// one, and tests/e2e/journal-offer.spec.ts fails until it is:
//
//   offer   listed under "Their answers" or "Your notes", one tick each
//   vendors listed under "The day", with their contact details taken out
//   careful listed last, under "Think twice about these": family dynamics,
//           health, accessibility, anything sensitive, and grown-ups' names
//   brings  one that brings the kids in without asking for them: listed with the
//           careful ones, and not at all while the kids are to be kept out
//   kids    asked about the kids alone: offered only when they may be shown
//   never   a question that asks for, or whose own example or usual answer
//           holds, a child's name or age (the family groupings, a birthday's
//           kind); any place, which the project names itself, but for a choice
//           between kinds of place; how to reach someone; the booking and what
//           it costs; how they found Julian; a file or a link; what may be
//           shared, which the page shows as their limits; the names, the day and
//           the guests, which are facts of their own; and a session that's
//           another day's
//
// A question a form no longer asks keeps its line (retired-questions.ts).
// Server-side, beside the forms.

import { SERVICE_FAMILY, knownService, type FamilyId } from "./discovery-guides";
import { namesIn } from "./post-check";
import type { QuestionnaireSlug } from "./questionnaire-rules";
import type { ServiceSlug } from "./types";

export type AnswerPlace = "offer" | "careful" | "brings" | "vendors" | "kids" | "never";
type Lists = { offer: string; never: string } & Partial<Record<AnswerPlace, string>>;

const EVERY_FORM =
  "fullName email phone instagram bookingStatus package eventDate referral referralOther bundleInterest inspirationFiles";

export const JOURNAL_ANSWERS: Record<QuestionnaireSlug, Lists> = {
  weddings: {
    offer:
      "stylePreference stylePreferenceOther vibe moodVibe gettingReady partnerGettingReady firstLook detailPhotos uniqueElements familyPortraitsPlanned ceremonyIndoorOutdoor weatherBackup weatherBackupOther ceremonyStartTime ceremonyType expectedCeremonyLength ceremonyLength culturalElements ceremonyMoments ceremonyRestrictions receptionMoments specialDances sunsetPortraits sunsetTime formalExit formalExitDescription additionalReception vendorMeals photoStartTime gettingReadyTime firstLookTime cocktailHourTime receptionStartTime sendoffTime timelineNotes elopementWitnesses elopementPortraitTime elopementOutfitChange specialEntrance speeches cakeCutting",
    careful: "partnerPronouns firstLookWith brideParentsNames groomParentsNames grandparentsNames familyPortraitNotes anythingElse",
    brings: "mustTakePhotos weddingParty",
    vendors:
      "bookedVendors plannerInfo videographerInfo djInfo floristInfo catererInfo hmuaInfo officiantInfo venueCoordinatorInfo otherVendors",
    never:
      "partnerFullName engagementWanted engagementLocationIdeas engagementTimeframe engagementNotes gettingReadyAddress partnerGettingReadyAddress essentialsSecondShooter brideSiblingsNames groomSiblingsNames additionalFamilyGroupings venueName venueAddress ceremonyVenue cocktailHourLocation receptionVenue guestCount sharingConsent sharingChannels sharingPhotoTypes sharingLimits sharingNotes",
  },
  "wedding-films": {
    offer:
      "leadRolePreference gettingReadyTime gettingReadyStart ceremonyStartTime ceremonyStart receptionEnd ceremonyType expectedCeremonyLength culturalElements audioSetup audioNotes droneAllowed danceOrder specialReceptionElements howWeMet proposalStory filmMessage musicLove musicAvoid vibe moodKeywords liveStreamPlanned liveStreamWifiCheck anythingElse",
    careful: "partnerPronouns speakers bridalPartyInterview",
    vendors: "separatePhotographer plannerInfo plannerContact venueCoordinatorInfo venueContact",
    never:
      "partnerFullName venueName venueAddress interviewSchedulingPreference liveStreamHeadcount engagementSessionDate engagementBRoll sharingIntent rawFootageDelivery",
  },
  "engagements-couples": {
    offer:
      "relationshipLength howWeMet howYouMet vibe proposalTimeOfDay proposalArrival proposalSignal proposalRingDetails proposalBackupPlan sessionPurpose timeOfDay timeOfDayPref outfitCount outfitIdeas propsPetsDetails anythingElse",
    careful: "proposalAccomplices nervousAbout",
    never:
      "partnerFullName partnerName proposalDate proposalLocation proposalHidingPlan proposalAfterPlan locationIdeas preferredDateWindow vibeReferences partOfWeddingBooking weddingDate weddingVenueCity saveTheDateDeadline",
  },
  "cultural-milestones": {
    offer: "language religiousService ceremonyTime ceremonyRestrictions courtSize traditions",
    brings: "specialMoments anythingElse",
    never:
      "honoreeName celebrationType celebrationOther mustTakePhotos venueName venueAddress ceremonyVenue receptionVenue guestCount preEventSession preEventLocation",
  },
  "family-portraits": {
    offer:
      "adultCount pets petsJoining petDetails totalHeadcount travelingFamily lastMinuteAdditions outfitPalette outfitChanges wardrobeHelp wardrobeConsult vibe indoorOutdoor timeOfDay backupPlan endUse",
    careful: "wardrobeNervousAbout",
    brings: "accessibilityNotes anythingElse",
    kids: "kidCount",
    never: "youngKidAges groupCombos locationIdeas secondLocation preferredDateWindow offLimits",
  },
  "family-celebrations": {
    offer: "setupAccess keyMoments",
    brings: "topThree specialNotes anythingElse",
    never: "guestOfHonor celebrationType celebrationOther formalPortraits venueName venueAddress venue guestCount secondShooter",
  },
  "corporate-community-events": {
    offer:
      "organization eventName eventType multiDay multiDaySchedule conferenceSchedule expectedAttendance runOfShow shotPriorities logoCapture sameDay usage press residentVibes anythingElse",
    careful: "vips",
    never: "venueName venueAddress venue pressContact onSiteContact",
  },
  "brand-commercial": {
    offer:
      "brandName brandOneLiner brandAge workedTogetherBefore endUse endUseOther classType classCount classSize participantsBriefed modelReleases classMoments instructorPortraits skuCount styleMix artDirection stylingMaterials backgroundPref colorPalette modelsInFrame aspectRatios miniWhat miniWardrobe miniHeroDeliverable runOfShow sameDaySocialSelects finalDeadline fileFormats recurringPotential anythingElse",
    careful: "classInstructors",
    never: "brandWebsite brandInstagram classVenue miniLocation halfDayLocations verticalReelsAddon rushGallery brandGuidelines",
  },
  "concerts-performances": {
    offer:
      "doorsTime showStart setSchedule soundcheckAccess soundcheckTime rehearsalAccess rehearsalTime backstage backstageRecital threeSongRule shotRestrictions shotPriorities recitalPriorities sameDay usage anythingElse",
    careful: "billing",
    never: "venueName venueAddress venue stageManagerContact",
  },
  maternity: {
    offer: "sessionType wardrobeHelp partner pets",
    careful: "weeksAtSession healthConsiderations",
    brings: "anythingElse",
    kids: "siblings",
    never: "dueDate siblingDetails inspiration",
  },
  newborn: {
    offer: "pets heirlooms wardrobeHelp",
    brings: "feedingNotes anythingElse",
    kids: "siblings",
    never: "babyName birthDate sessionWindow address siblingDetails",
  },
  portraiture: {
    offer: "purpose purposeOther endUse vibe outfits outfitDescriptions wardrobeHelp locationPreference anythingElse",
    careful: "pacingNotes",
    never: "locationIdeas inspiration",
  },
  graduation: {
    offer: "degree capGownAvailable capGownColors sessionType additionalGrads familyCount permitAssistance outfits props",
    brings: "anythingElse",
    never: "graduateName school graduationDate squadNames familyMembers mustTakeCombos locationIdeas campusName inspiration",
  },
  "corporate-headshots": {
    offer:
      "sessionType company teamSize halfDayHeadcount locationType spaceAvailable scheduling deadline background brandColors retouchingStyle wardrobeHelp wardrobeGuidance endUse anythingElse",
    careful: "accessibility",
    never: "locationAddress onSiteContact",
  },
};

// The strictest first, for a question two lists could have.
const STRICTEST: readonly AnswerPlace[] = ["never", "kids", "brings", "careful", "vendors", "offer"];
const placeIn = (lists: Partial<Record<AnswerPlace, string>>, id: string) =>
  STRICTEST.find((place) => lists[place]?.split(" ").includes(id));

// Where a form's question goes, or undefined for one nobody has placed.
export function answerPlace(service: QuestionnaireSlug, id: string): AnswerPlace | undefined {
  return EVERY_FORM.split(" ").includes(id) ? "never" : placeIn(JOURNAL_ANSWERS[service], id);
}

// ── The call ──
//
// By the guide the question is asked in, as "<section>.<question>". The ones
// about money are left out before this is asked (callAnswers in
// src/lib/shoot-plan.ts).

type CallLists = Partial<Record<"offer" | "careful" | "brings" | "never", string>>;
export type CallPlace = keyof CallLists;

export const JOURNAL_CALLS: Record<FamilyId, CallLists> = {
  general: {
    offer:
      "people.looking-forward people.stressing people.past-photos people.camera-comfort event.guest-count event.timeline event.must-haves event.vibe priorities.photos-for priorities.style priorities.coverage priorities.needed-by priorities.prints",
    brings: "people.occasion people.who-in-photos people.in-a-few-words",
    never: "event.date event.location",
  },
  couples: {
    offer:
      "people.how-met people.proposal people.describe-each-other people.most-excited people.stressing people.past-photos people.camera-comfort event.guest-count event.timeline event.traditions event.vendors event.first-look event.must-haves event.vibe priorities.photos-for priorities.style priorities.coverage priorities.second-shooter priorities.film priorities.albums",
    careful: "event.party-family",
    never: "event.date-flexible event.venues priorities.engagement",
  },
  celebrations: {
    offer:
      "people.looking-forward people.biggest-stress people.court-size people.past-photos event.guest-count event.timeline event.service-photo-rules event.traditions event.surprises event.languages event.vendors priorities.photo-use priorities.coverage priorities.second-shooter priorities.social-selects priorities.style priorities.albums-prints",
    careful: "people.family-dynamics",
    brings: "people.guest-of-honor people.milestone-meaning people.camera-comfort priorities.must-have-moments",
    never: "people.vips event.date-flexibility event.venues priorities.family-portraits priorities.pre-event-portraits",
  },
  family: {
    offer:
      "people.past-photos event.time-of-day event.wardrobe-help event.heirlooms priorities.photo-use priorities.posed-or-candid priorities.editing-style priorities.session-length priorities.needed-by priorities.prints-albums",
    careful: "event.weeks-along",
    brings:
      "people.who-in-photos people.personalities people.temperament people.camera-shy people.this-stage people.worries event.naps-and-feeding event.comfort-pacing priorities.must-have-shots priorities.sharing-limits",
    never: "people.due-date people.kids-ages event.date-window event.home-or-location event.location-ideas priorities.first-year-series",
  },
  individual: {
    offer:
      "people.what-you-do people.whats-next people.in-a-few-words people.proud-of people.agency-status people.camera-comfort people.past-photos event.outfit-changes event.cap-and-gown event.hair-makeup event.vibe priorities.photo-purpose priorities.where-used priorities.references priorities.style priorities.concept priorities.retouching-level priorities.session-length priorities.turnaround priorities.prints",
    careful: "people.plan-around",
    brings: "event.who-is-joining",
    never: "event.date-or-deadline event.studio-or-outdoor event.meaningful-spots event.permit-locations",
  },
  business: {
    offer:
      "people.business-overview people.target-customer people.brand-personality people.project-stress people.past-shoots people.camera-comfort event.shoot-type event.volume event.property-size event.deadline event.team-scheduling event.space-prep priorities.end-use priorities.usage-rights priorities.brand-guidelines priorities.background priorities.retouching priorities.match-existing priorities.social-extras priorities.listing-extras priorities.recurring",
    careful: "people.sign-off",
    never: "people.decision-maker event.shoot-date event.location event.access",
  },
  "live-events": {
    offer:
      "people.your-role people.organization people.audience people.photo-approval people.biggest-worry event.single-or-multi-day event.run-of-show event.attendance event.access event.restrictions event.lighting event.credentials event.recurring priorities.photo-use priorities.must-have-shots priorities.candid-or-posed priorities.past-coverage priorities.coverage-hours priorities.same-day-selects priorities.gallery-turnaround priorities.second-shooter priorities.add-ons",
    careful: "people.key-people people.opt-outs",
    never: "people.decision-maker people.on-site-contact event.venue",
  },
};
// The questions a service's guide asks in place of its family's, or beside them.
const SERVICE_CALLS: Partial<Record<ServiceSlug, CallLists>> = {
  "wedding-films": { offer: "film.lead film.length film.audio film.drone film.raw-footage film.watch" },
  "engagements-couples": {
    offer:
      "people.how-met people.describe-each-other people.this-season people.camera-comfort people.past-photos priorities.photos-for priorities.style priorities.session-length priorities.image-count priorities.albums event.occasion event.time-of-day event.outfits",
    careful: "people.surprise-partner event.extras event.proposal-plan",
    never: "priorities.wedding-coverage event.wedding-date event.location",
  },
};
// What they asked him is about the booking as often as not, and is read for
// money besides.
const EVERY_CALL: CallLists = { careful: "close.their-questions" };

// Words that ask for what's never offered, for a question no list has (written
// for one client, or by an earlier guide), and for the tests that hold every
// list to them.
const CHILD =
  "(?:kids?|kiddos?|kiddies|child(?:ren)?|sons?|daughters?|(?:little|tiny) (?:ones?|guys?|m[ae]n|girls?|boys?|lad(?:y|ies)|dudes?|budd(?:y|ies)|fellas?|humans?|nuggets?|peanuts?|beans?)|munchkins?|tots?|(?:first|middle|last)[- ]?born|(?:big|little|older|younger|baby) (?:brother|sister)s?|(?:the|your) (?:boys?|girls?|juniors?|youngest|oldest|eldest|bump|new arrival)|tweens?|preschoolers?|bab(?:y|ies)|newborn|siblings?|grandkids?|grandchild(?:ren)?|nieces?|nephews?|twins?|triplets|toddlers?|teens?|teenagers?|honoree|graduates?|guest of honor|birthday (?:boy|girl)|quincea\u00f1era)";
export const NEVER_ASKED = new RegExp(
  [
    // How to reach someone.
    "\\baddress|\\bphone\\b|\\bcell\\b|e-?mail|\\bcontact\\b|instagram|website",
    // A child's name, age or school.
    `\\b${CHILD}(?:'s|s'|\u2019s|s\u2019)?\\b[^?.]*\\b(?:names?|named|called|born|due|turn(?:s|ing|ed)?|grade)\\b`,
    `\\bnames?\\b[^?.]*\\b${CHILD}\\b`,
    "\\bages?\\b|\\baged\\b|how old|how young|\\bbirth|\\b\\d+(?:st|nd|rd|th) birthday|(?:what|which) grade\\b|sweet 16|quincea\u00f1era|due date|school|hospital|by name",
    `\\([^)]*\\b\\p{Lu}\\p{Ll}+, \\d{1,2}\\)`,
    // Family groupings, whose usual answer names the kids.
    "\\b(?:groupings?|group combos?|combinations?)\\b",
    // How they found him.
    "find me\\b|found (?:me|us)\\b|hear(?:d)? (?:about|of)|referr|recommend(?:ed)? me|come across (?:me|my)",
    // What it costs.
    "budget|\\bprices?\\b|\\bcosts?\\b",
    // Where.
    "\\bwhere\\b|\\blocations?\\b|\\bvenues?\\b|\\bplaces?\\b|\\bspots?\\b|neighbo(?:u)?rhood|\\bparks?\\b|at home\\b|your (?:home|house)\\b",
  ].join("|"),
  "iu",
);
// One that sounds sensitive.
export const SENSITIVE =
  /family dynamics|\bhealth|accessib|mobility|sensory|sensitive|custod|divorc|medical|anxiety|pregnan|weeks along|how far along|nervous|pronoun|rather not/i;
// One that brings the kids in.
export const BRINGS_KIDS = new RegExp(
  `\\b${CHILD}\\b|who (?:would|will|'ll|else|all)[^?]*\\b(?:be|is|join|in)\\b|\\b(?:nap|feeding)s?\\b|\\bturn(?:s|ing|ed)? (?:\\d|1[0-7]|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven)teen)\\b`,
  "iu",
);
const LITTLE_NAME = /\b[Ll]ittle \p{Lu}|\b(?:Jr\b|Junior\b)/u;
// A "he" or a "she" may be a child, unless the question names who it is.
const THEY = /\b(?:he|she|him|her|his|hers)\b/i;
const PARTNER = /\b(?:partner|fianc[e\u00e9]e?|husband|wife|spouse|other half|bride|groom)\b/i;

// Whether a question written for one client is about anyone but the couple, as
// far as its words tell: a child however it's put, or a name that isn't one of
// theirs (`couple`, a word each).
function bringsSomeone(ask: string, couple: readonly string[]): boolean {
  const theirs = new Set(couple.map((name) => name.toLowerCase()));
  const named = namesIn(ask).map((name) => name.toLowerCase());
  if (BRINGS_KIDS.test(ask) || LITTLE_NAME.test(ask) || named.some((name) => !theirs.has(name))) return true;
  return THEY.test(ask) && !PARTNER.test(ask) && !named.length;
}

// The lists a guide's own questions are in: its service's, its family's, and the
// ones every call asks.
function guideLists(serviceType: string | undefined): CallLists[] {
  const slug = knownService(serviceType);
  return [(slug && SERVICE_CALLS[slug]) ?? {}, JOURNAL_CALLS[slug ? SERVICE_FAMILY[slug] : "general"], EVERY_CALL];
}
// Where a guide's question goes, or undefined for one nobody has placed.
export const guidePlace = (key: string, serviceType: string | undefined): CallPlace | undefined =>
  guideLists(serviceType)
    .map((lists) => placeIn(lists, key) as CallPlace | undefined)
    .find(Boolean);

// Where a call's answer goes: by the guide, for a question it asks today
// (`known`), and for any other by the strictest its key has in any guide and its
// own words allow. The AI writes those from what a client wrote, so one can name
// a child outright. One whose question nobody kept can't be told, so it sits with
// the careful ones.
export function callPlace(key: string, ask: string | undefined, serviceType: string | undefined, known: boolean, couple: readonly string[] = []): CallPlace {
  if (known) return guidePlace(key, serviceType) ?? "never";
  if (!ask) return "careful";
  if (NEVER_ASKED.test(ask)) return "never";
  const words = bringsSomeone(ask, couple) ? "brings" : SENSITIVE.test(ask) ? "careful" : "offer";
  const anywhere = [...Object.values(JOURNAL_CALLS), ...Object.values(SERVICE_CALLS), EVERY_CALL].map((lists) => placeIn(lists, key));
  return STRICTEST.find((place) => place === words || anywhere.includes(place)) as CallPlace;
}
