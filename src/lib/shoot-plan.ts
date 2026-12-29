// Where every answer goes on the shoot plan, the PDF Julian prints before a
// shoot (src/lib/shoot-plan-pages.ts puts one together). Each question has one
// home: a questionnaire's by service, since the same id means different things
// in different forms, and a call's by the guide it's asked in. A test fails when
// a form or a guide gains a question this table doesn't name.
//
// The table also says what is never printed (`NEVER`: the booking itself, how
// they found him, the call's budget), and what is on Julian's own copy alone
// (`his`). The copy he hands over holds only the homes without it, and nothing
// from the call. For the server: a form's questions load every price.

import { SERVICE_FAMILY, answerKey, guideQuestions, knownService, discoveryGuide, type FamilyId } from "./discovery-guides";
import type { QuestionnaireSlug } from "./questionnaire-rules";
import type { ServiceSlug } from "./types";

// The plan's sections, in the order they print. "At a glance" opens it under
// the names, with no title of its own.
export const PLAN_SECTIONS = [
  { id: "glance", title: "At a glance" },
  { id: "runs", title: "How it runs" },
  { id: "feel", title: "The feel" },
  { id: "matters", title: "What matters most" },
  { id: "gently", title: "Go gently" },
  { id: "timeline", title: "Timeline" },
  { id: "photos", title: "Photo list" },
  { id: "looks", title: "Looks and setup" },
  { id: "people", title: "People and vendors" },
  { id: "places", title: "Places" },
  { id: "brief", title: "From the brief" },
  { id: "also", title: "Also answered" },
] as const;

export type SectionId = (typeof PLAN_SECTIONS)[number]["id"];

// The parts of the photo list, in the order they print.
export const PHOTO_PARTS = ["details", "moments", "family", "musts"] as const;
export type PhotoPart = (typeof PHOTO_PARTS)[number];

export type Home = {
  section: SectionId;
  // What the answer is called beside it. One in "Also answered" prints under
  // its whole question instead, after this when the question alone wouldn't
  // say what it's about.
  label: string;
  // On Julian's own copy alone.
  his?: true;
  // Tick boxes in the photo list, one for each pick or line, under `label`.
  ticks?: PhotoPart;
};

export const NEVER = "never";
type Entry = Home | typeof NEVER;

const at = (section: SectionId, label: string): Home => ({ section, label });
const his = (section: SectionId, label: string): Home => ({ section, label, his: true });
// A part of the photo list.
const list = (ticks: PhotoPart, label: string): Home => ({ section: "photos", label, ticks });
// What can't be missed: said under "What matters most", and ticked in the list.
const must = (label: string): Home => ({ section: "matters", label, ticks: "musts" });
// A time of day, a row of the timeline (DAY).
const TIME: Home = { section: "timeline", label: "" };
// Printed under its question, on both copies or on his alone.
const ALSO: Home = { section: "also", label: "" };
const HIS_ALSO: Home = { section: "also", label: "", his: true };
// About their engagement session, not the day.
const HIS_ENGAGEMENT: Home = { section: "also", label: "Engagement session", his: true };

// ── The day's own order ──

// A form's time questions, in the order the day goes, whatever the clock says:
// a send-off at 12:15 AM stays last. `place` is the question that says where, and
// `ends` marks a time his work is over by.
export type DayRow = { id: string; what: string; place?: string; ends?: true };
export const DAY: Partial<Record<QuestionnaireSlug, readonly DayRow[]>> = {
  weddings: [
    { id: "photoStartTime", what: "Photos start" },
    { id: "gettingReadyTime", what: "Getting ready", place: "gettingReadyAddress" },
    { id: "firstLookTime", what: "First look" },
    { id: "ceremonyStartTime", what: "Ceremony", place: "venueName" },
    { id: "cocktailHourTime", what: "Cocktail hour", place: "cocktailHourLocation" },
    { id: "receptionStartTime", what: "Reception", place: "receptionVenue" },
    { id: "sunsetTime", what: "Sunset portraits" },
    { id: "sendoffTime", what: "Send-off", ends: true },
  ],
  "wedding-films": [
    { id: "gettingReadyTime", what: "Getting ready" },
    { id: "ceremonyStartTime", what: "Ceremony", place: "venueName" },
    { id: "receptionEnd", what: "Reception ends", ends: true },
  ],
  "engagements-couples": [{ id: "proposalTimeOfDay", what: "The proposal", place: "proposalLocation" }],
  "cultural-milestones": [{ id: "ceremonyTime", what: "Ceremony", place: "venueName" }],
  "family-celebrations": [{ id: "setupAccess", what: "In to photograph the setup", place: "venueName" }],
  "concerts-performances": [
    { id: "rehearsalTime", what: "Rehearsal" },
    { id: "soundcheckTime", what: "Soundcheck" },
    { id: "doorsTime", what: "Doors" },
    { id: "showStart", what: "Show starts", place: "venueName" },
  ],
};

// The questions that name a place outright, in the order they'd be gone to, for
// the first place of a project that has none.
export const FIRST_PLACE = [
  "gettingReadyAddress",
  "venueName",
  "proposalLocation",
  "address",
  "locationAddress",
  "classVenue",
  "miniLocation",
  "preEventLocation",
] as const;

// ── The questionnaires ──

// The first two sections of every form. The names, the date and the guests are
// the project's own where it has them, so these stand in for what it lacks.
const EVERY_FORM: Record<string, Entry> = {
  fullName: at("glance", "Names"),
  email: his("people", "Email"),
  phone: his("people", "Phone"),
  instagram: his("people", "Instagram"),
  bookingStatus: NEVER,
  package: NEVER,
  eventDate: at("glance", "Date"),
};
const REFERENCES: Home = at("feel", "References");
const PHOTOS_FOR: Home = at("matters", "The photos are for");
const DEADLINE: Home = at("timeline", "Deadline");
const VENUE = { venueName: at("places", "Venue"), venueAddress: at("places", "Venue") };
const SECOND_OPINION: Home = his("looks", "Second opinion on outfits");

export const FORM_HOMES: Record<QuestionnaireSlug, Record<string, Entry>> = {
  weddings: {
    ...EVERY_FORM,
    partnerFullName: at("glance", "Names"),
    partnerPronouns: at("people", "Pronouns"),
    stylePreference: at("feel", "Style"),
    stylePreferenceOther: at("feel", "Style"),
    vibe: at("feel", "Mood"),
    engagementWanted: HIS_ENGAGEMENT,
    engagementLocationIdeas: HIS_ENGAGEMENT,
    engagementTimeframe: HIS_ENGAGEMENT,
    engagementNotes: HIS_ENGAGEMENT,
    gettingReady: ALSO,
    gettingReadyAddress: at("places", "Getting ready"),
    partnerGettingReady: ALSO,
    partnerGettingReadyAddress: at("places", "Partner getting ready"),
    essentialsSecondShooter: NEVER,
    firstLook: at("timeline", "First look"),
    firstLookWith: at("timeline", "First look with"),
    weddingParty: at("people", "Wedding party"),
    detailPhotos: list("details", "Details"),
    mustTakePhotos: must("Must-have photos"),
    uniqueElements: at("matters", "What's unique"),
    // The list's own line, and the names its groupings are made from
    // (family-groupings.ts).
    familyPortraitsPlanned: at("photos", "Family photos"),
    brideParentsNames: list("family", "Family photos"),
    groomParentsNames: list("family", "Family photos"),
    brideSiblingsNames: list("family", "Family photos"),
    groomSiblingsNames: list("family", "Family photos"),
    grandparentsNames: list("family", "Family photos"),
    additionalFamilyGroupings: list("family", "Family photos"),
    familyPortraitNotes: at("gently", "Family"),
    venueName: at("places", "Ceremony"),
    venueAddress: at("places", "Ceremony"),
    ceremonyIndoorOutdoor: at("places", "Indoor or outdoor"),
    weatherBackup: at("places", "If it rains"),
    weatherBackupOther: at("places", "If it rains"),
    ceremonyStartTime: TIME,
    ceremonyType: ALSO,
    expectedCeremonyLength: ALSO,
    culturalElements: at("matters", "Traditions"),
    ceremonyMoments: list("moments", "Ceremony"),
    ceremonyRestrictions: at("gently", "At the ceremony"),
    receptionVenue: at("places", "Reception"),
    guestCount: at("glance", "Guests"),
    receptionMoments: list("moments", "Reception"),
    specialDances: list("moments", "Dances"),
    sunsetPortraits: ALSO,
    sunsetTime: TIME,
    formalExit: ALSO,
    formalExitDescription: at("timeline", "Send-off"),
    additionalReception: at("timeline", "At the reception"),
    vendorMeals: at("people", "Vendor meals"),
    bookedVendors: at("people", "Booked so far"),
    plannerInfo: at("people", "Planner"),
    videographerInfo: at("people", "Videographer"),
    djInfo: at("people", "DJ or band"),
    floristInfo: at("people", "Florist"),
    catererInfo: at("people", "Caterer"),
    hmuaInfo: at("people", "Hair and makeup"),
    officiantInfo: at("people", "Officiant"),
    venueCoordinatorInfo: at("people", "Venue coordinator"),
    otherVendors: at("people", "Other vendors"),
    photoStartTime: TIME,
    gettingReadyTime: TIME,
    firstLookTime: TIME,
    cocktailHourTime: TIME,
    cocktailHourLocation: at("places", "Cocktail hour"),
    receptionStartTime: TIME,
    sendoffTime: TIME,
    timelineNotes: at("timeline", "Their note"),
    elopementWitnesses: at("people", "With the two of them"),
    elopementPortraitTime: at("timeline", "Portraits after"),
    elopementOutfitChange: at("looks", "Outfit change"),
    referral: NEVER,
    sharingConsent: at("gently", "Sharing"),
    sharingChannels: at("gently", "Sharing"),
    sharingPhotoTypes: at("gently", "Sharing"),
    sharingLimits: at("gently", "Sharing"),
    sharingNotes: at("gently", "Sharing"),
    inspirationFiles: REFERENCES,
    // Asked with "Nothing here gets shared."
    anythingElse: HIS_ALSO,
    bundleInterest: NEVER,
    // No longer asked, as celebrations' second shooter isn't. A question that
    // goes keeps its line here (retired-questions.ts), so an old answer prints.
    specialEntrance: ALSO,
    speeches: ALSO,
    cakeCutting: ALSO,
  },
  "wedding-films": {
    ...EVERY_FORM,
    partnerFullName: at("glance", "Names"),
    partnerPronouns: at("people", "Pronouns"),
    leadRolePreference: at("runs", "Who leads"),
    ...VENUE,
    gettingReadyTime: TIME,
    ceremonyStartTime: TIME,
    receptionEnd: TIME,
    ceremonyType: ALSO,
    expectedCeremonyLength: ALSO,
    culturalElements: at("matters", "Traditions"),
    audioSetup: at("runs", "Sound"),
    audioNotes: at("runs", "Sound"),
    droneAllowed: at("runs", "Drone"),
    speakers: at("timeline", "Speeches"),
    danceOrder: at("timeline", "Dances"),
    specialReceptionElements: must("Moments to capture"),
    howWeMet: HIS_ALSO,
    proposalStory: HIS_ALSO,
    filmMessage: at("matters", "What the film should say"),
    bridalPartyInterview: at("people", "To sit down with"),
    interviewSchedulingPreference: at("timeline", "Sit-down session"),
    musicLove: at("feel", "Songs they love"),
    musicAvoid: at("feel", "Songs to avoid"),
    vibe: at("feel", "Mood"),
    engagementSessionDate: HIS_ALSO,
    engagementBRoll: HIS_ALSO,
    liveStreamPlanned: at("runs", "Live stream"),
    liveStreamHeadcount: at("runs", "Watching the stream"),
    liveStreamWifiCheck: at("runs", "Venue Wi-Fi checked"),
    sharingIntent: at("gently", "Sharing"),
    rawFootageDelivery: NEVER,
    separatePhotographer: at("people", "Photographer"),
    plannerInfo: at("people", "Planner"),
    venueCoordinatorInfo: at("people", "Venue contact"),
    anythingElse: ALSO,
    bundleInterest: NEVER,
  },
  "engagements-couples": {
    ...EVERY_FORM,
    partnerFullName: at("glance", "Names"),
    relationshipLength: HIS_ALSO,
    howWeMet: HIS_ALSO,
    vibe: at("feel", "The two of them"),
    proposalDate: at("runs", "Proposal date"),
    proposalTimeOfDay: TIME,
    proposalLocation: at("places", "The proposal"),
    proposalArrival: at("runs", "How they arrive"),
    proposalHidingPlan: at("runs", "Where to hide"),
    proposalSignal: at("runs", "The signal"),
    proposalAccomplices: at("runs", "Who's in on it"),
    proposalAfterPlan: at("runs", "Right after"),
    proposalRingDetails: must("The ring"),
    proposalBackupPlan: at("runs", "Backup plan"),
    sessionPurpose: at("matters", "The session is for"),
    preferredDateWindow: HIS_ALSO,
    timeOfDay: at("timeline", "Time of day"),
    locationIdeas: at("places", "Ideas for places"),
    outfitCount: at("looks", "Outfits"),
    outfitIdeas: at("looks", "Outfits"),
    propsPetsDetails: at("looks", "Props, pets and details"),
    vibeReferences: REFERENCES,
    inspirationFiles: REFERENCES,
    nervousAbout: at("gently", "Off-limits or nervous about"),
    partOfWeddingBooking: NEVER,
    weddingDate: HIS_ALSO,
    weddingVenueCity: HIS_ALSO,
    saveTheDateDeadline: DEADLINE,
    anythingElse: ALSO,
    bundleInterest: NEVER,
  },
  "cultural-milestones": {
    ...EVERY_FORM,
    honoreeName: at("people", "Guest of honor"),
    celebrationType: at("runs", "Celebration"),
    celebrationOther: at("runs", "Celebration"),
    language: at("runs", "Languages"),
    religiousService: at("runs", "Religious service"),
    venueName: at("places", "Ceremony"),
    venueAddress: at("places", "Ceremony"),
    ceremonyTime: TIME,
    ceremonyRestrictions: at("gently", "At the ceremony"),
    receptionVenue: at("places", "Reception"),
    guestCount: at("glance", "Guests"),
    courtSize: at("people", "Court"),
    traditions: list("moments", "Traditions"),
    specialMoments: must("Special moments"),
    preEventSession: HIS_ALSO,
    preEventLocation: at("places", "Pre-event session"),
    mustTakePhotos: must("Must-have photos"),
    inspirationFiles: REFERENCES,
    referral: NEVER,
    anythingElse: ALSO,
  },
  "family-portraits": {
    ...EVERY_FORM,
    adultCount: at("people", "Adults"),
    kidCount: at("people", "Kids"),
    youngKidAges: at("people", "Kids' ages"),
    accessibilityNotes: at("gently", "Pacing and access"),
    pets: at("people", "Pets"),
    petDetails: at("gently", "Pets"),
    totalHeadcount: at("people", "Everyone together"),
    travelingFamily: at("people", "Traveling in"),
    lastMinuteAdditions: at("people", "Last-minute additions"),
    groupCombos: list("family", "Family photos"),
    outfitPalette: at("looks", "Outfits"),
    outfitChanges: at("looks", "Outfit changes"),
    wardrobeHelp: SECOND_OPINION,
    inspirationFiles: REFERENCES,
    wardrobeNervousAbout: at("gently", "Nervous about wearing"),
    vibe: at("feel", "Mood"),
    indoorOutdoor: at("places", "Indoor or outdoor"),
    locationIdeas: at("places", "Ideas for places"),
    secondLocation: at("places", "Second place"),
    timeOfDay: at("timeline", "Time of day"),
    preferredDateWindow: HIS_ALSO,
    backupPlan: at("places", "If it rains"),
    offLimits: at("gently", "Off-limits"),
    endUse: PHOTOS_FOR,
    anythingElse: ALSO,
    bundleInterest: NEVER,
  },
  "family-celebrations": {
    ...EVERY_FORM,
    celebrationType: at("runs", "Celebration"),
    celebrationOther: at("runs", "Celebration"),
    guestOfHonor: at("people", "Guest of honor"),
    ...VENUE,
    guestCount: at("glance", "Guests"),
    setupAccess: TIME,
    keyMoments: list("moments", "Moments"),
    topThree: must("Top three moments"),
    formalPortraits: list("family", "Family photos"),
    specialNotes: at("gently", "Unique or sensitive"),
    referral: NEVER,
    anythingElse: ALSO,
    bundleInterest: NEVER,
    secondShooter: NEVER,
  },
  "corporate-community-events": {
    ...EVERY_FORM,
    organization: at("people", "Organization"),
    eventName: at("runs", "Event"),
    eventType: at("runs", "Event"),
    ...VENUE,
    multiDay: at("timeline", "More than one day"),
    multiDaySchedule: at("timeline", "Days and hours"),
    conferenceSchedule: at("timeline", "Daily schedule"),
    expectedAttendance: at("glance", "Guests"),
    runOfShow: at("timeline", "Run of show"),
    vips: at("people", "People not to miss"),
    shotPriorities: list("moments", "Priorities"),
    logoCapture: must("Logos and signs"),
    sameDay: HIS_ALSO,
    usage: PHOTOS_FOR,
    press: at("runs", "Press credentials needed"),
    pressContact: at("people", "Press contact"),
    residentVibes: at("feel", "Tone"),
    onSiteContact: at("people", "On-site contact"),
    anythingElse: ALSO,
  },
  "brand-commercial": {
    ...EVERY_FORM,
    brandName: at("people", "Business"),
    brandWebsite: HIS_ALSO,
    brandInstagram: HIS_ALSO,
    brandOneLiner: at("people", "What they do"),
    brandAge: HIS_ALSO,
    workedTogetherBefore: HIS_ALSO,
    inspirationFiles: REFERENCES,
    endUse: PHOTOS_FOR,
    endUseOther: PHOTOS_FOR,
    classType: at("runs", "Class"),
    classVenue: at("places", "Studio or venue"),
    classInstructors: at("people", "Instructors"),
    classCount: at("runs", "Classes to cover"),
    classSize: at("people", "People in a class"),
    participantsBriefed: at("gently", "Told about the photos"),
    modelReleases: at("gently", "Model releases"),
    classMoments: must("Moments to capture"),
    instructorPortraits: ALSO,
    skuCount: at("runs", "Products"),
    styleMix: at("feel", "Style"),
    artDirection: at("people", "On set to direct"),
    stylingMaterials: at("looks", "Props and styling"),
    backgroundPref: at("looks", "Background"),
    colorPalette: at("feel", "Colors and mood"),
    modelsInFrame: at("people", "Models or hands"),
    aspectRatios: at("looks", "Sizes"),
    miniWhat: at("runs", "Shooting"),
    miniLocation: at("places", "Address"),
    miniWardrobe: at("looks", "Wardrobe and styling"),
    miniHeroDeliverable: must("The one they need most"),
    runOfShow: at("timeline", "Hour by hour"),
    halfDayLocations: at("places", "Places for the half day"),
    sameDaySocialSelects: HIS_ALSO,
    verticalReelsAddon: NEVER,
    finalDeadline: DEADLINE,
    rushGallery: NEVER,
    fileFormats: at("looks", "File formats"),
    recurringPotential: HIS_ALSO,
    brandGuidelines: at("feel", "Brand guidelines"),
    anythingElse: ALSO,
  },
  "concerts-performances": {
    ...EVERY_FORM,
    billing: at("people", "Performing"),
    ...VENUE,
    doorsTime: TIME,
    showStart: TIME,
    setSchedule: at("timeline", "Set schedule"),
    soundcheckAccess: at("runs", "Soundcheck"),
    soundcheckTime: TIME,
    rehearsalAccess: at("runs", "Rehearsal"),
    rehearsalTime: TIME,
    backstage: at("runs", "Backstage"),
    backstageRecital: at("runs", "Backstage"),
    threeSongRule: at("gently", "Three songs, no flash"),
    shotRestrictions: at("gently", "Photo rules"),
    shotPriorities: list("moments", "Priorities"),
    recitalPriorities: list("moments", "Priorities"),
    sameDay: HIS_ALSO,
    usage: PHOTOS_FOR,
    stageManagerContact: at("people", "On-site contact"),
    anythingElse: ALSO,
  },
  maternity: {
    ...EVERY_FORM,
    dueDate: HIS_ALSO,
    weeksAtSession: at("gently", "Weeks along"),
    sessionType: at("feel", "Mood"),
    wardrobeHelp: SECOND_OPINION,
    partner: at("people", "Partner in the photos"),
    siblings: at("people", "Siblings or kids"),
    siblingDetails: at("people", "Siblings or kids"),
    pets: at("people", "Pets"),
    healthConsiderations: at("gently", "Health and pacing"),
    inspiration: REFERENCES,
    inspirationFiles: REFERENCES,
    anythingElse: ALSO,
    bundleInterest: NEVER,
  },
  newborn: {
    ...EVERY_FORM,
    babyName: at("people", "Baby"),
    birthDate: HIS_ALSO,
    sessionWindow: HIS_ALSO,
    address: at("places", "The session"),
    siblings: at("people", "Siblings"),
    siblingDetails: at("people", "Siblings"),
    pets: at("people", "Pets"),
    heirlooms: must("Heirlooms"),
    wardrobeHelp: SECOND_OPINION,
    feedingNotes: at("gently", "Feeding and sleep"),
    inspirationFiles: REFERENCES,
    anythingElse: ALSO,
    bundleInterest: NEVER,
  },
  portraiture: {
    ...EVERY_FORM,
    purpose: PHOTOS_FOR,
    purposeOther: PHOTOS_FOR,
    endUse: at("matters", "Where they'll be used"),
    vibe: at("feel", "Mood"),
    outfits: at("looks", "Outfits"),
    outfitDescriptions: at("looks", "Outfits"),
    wardrobeHelp: SECOND_OPINION,
    locationPreference: at("places", "Where"),
    locationIdeas: at("places", "Ideas for places"),
    inspiration: REFERENCES,
    inspirationFiles: REFERENCES,
    pacingNotes: at("gently", "Pacing and access"),
    referral: NEVER,
    anythingElse: ALSO,
  },
  graduation: {
    ...EVERY_FORM,
    graduateName: at("people", "Graduate"),
    school: at("people", "School"),
    degree: at("people", "Degree"),
    graduationDate: at("timeline", "Commencement"),
    capGownAvailable: at("looks", "Cap and gown"),
    capGownColors: at("looks", "Cap and gown"),
    sessionType: at("runs", "Session"),
    additionalGrads: at("people", "Other graduates"),
    squadNames: at("people", "Other graduates"),
    familyCount: at("people", "Family joining"),
    familyMembers: at("people", "Family joining"),
    mustTakeCombos: list("family", "Family and groups"),
    locationIdeas: at("places", "Ideas for places"),
    campusName: at("places", "On campus"),
    permitAssistance: at("places", "I'm to get the permit"),
    outfits: at("looks", "Outfits"),
    inspiration: REFERENCES,
    props: at("looks", "Props"),
    referral: NEVER,
    anythingElse: ALSO,
  },
  "corporate-headshots": {
    ...EVERY_FORM,
    sessionType: at("runs", "Session"),
    company: at("people", "Company"),
    teamSize: at("people", "Headcount"),
    halfDayHeadcount: at("people", "Headcount"),
    locationType: at("places", "Where"),
    locationAddress: at("places", "Address"),
    spaceAvailable: at("places", "Space to set up"),
    scheduling: at("runs", "Scheduling"),
    deadline: DEADLINE,
    background: at("looks", "Background"),
    brandColors: at("looks", "Brand colors"),
    retouchingStyle: at("looks", "Retouching"),
    wardrobeHelp: SECOND_OPINION,
    endUse: PHOTOS_FOR,
    accessibility: at("gently", "Pacing and access"),
    onSiteContact: at("people", "On-site contact"),
    referral: NEVER,
    anythingElse: ALSO,
  },
};

// A form's question, or undefined for one its form's table doesn't name.
export function formHome(service: QuestionnaireSlug, id: string): Entry | undefined {
  const homes = FORM_HOMES[service];
  return Object.hasOwn(homes, id) ? homes[id] : undefined;
}

// ── The call ──

// Anything kept under this section of a guide is about money, whatever it
// asks, now or in an earlier guide.
export const MONEY_SECTION = "investment.";

// Asked on every call. What they asked him is written for one client, so an
// answer to it is read for money first (isOneClients).
const THEIR_QUESTIONS = "close.their-questions";
const EVERY_CALL: Record<string, Entry> = {
  "investment.budget-range": NEVER,
  [THEIR_QUESTIONS]: ALSO,
};

const CALL_STYLE: Home = at("feel", "Style");
const PAST_PHOTOS: Home = at("feel", "Past photos");
const CAMERA_SHY: Home = at("gently", "Camera-shy");
const COVERAGE: Home = at("timeline", "Coverage");
const SAID_OF_TIME: Home = at("timeline", "Also said");
const TIME_OF_DAY: Home = at("timeline", "Time of day");
const IN_A_FEW_WORDS: Home = at("people", "In a few words");
const VENDORS: Home = at("people", "Vendors");

export const CALL_HOMES: Record<FamilyId, Record<string, Entry>> = {
  general: {
    "people.occasion": at("runs", "Occasion"),
    "people.who-in-photos": at("people", "In the photos"),
    "people.in-a-few-words": IN_A_FEW_WORDS,
    "people.looking-forward": ALSO,
    "people.stressing": ALSO,
    "people.past-photos": PAST_PHOTOS,
    "people.camera-comfort": CAMERA_SHY,
    "event.date": ALSO,
    "event.location": at("places", "Where"),
    "event.guest-count": ALSO,
    "event.timeline": SAID_OF_TIME,
    "event.must-haves": must("Must-have photos"),
    "event.vibe": at("feel", "Mood"),
    "priorities.photos-for": PHOTOS_FOR,
    "priorities.style": CALL_STYLE,
    "priorities.coverage": COVERAGE,
    "priorities.needed-by": DEADLINE,
    "priorities.prints": ALSO,
  },
  couples: {
    "people.how-met": ALSO,
    "people.proposal": ALSO,
    "people.describe-each-other": IN_A_FEW_WORDS,
    "people.most-excited": ALSO,
    "people.stressing": ALSO,
    "people.past-photos": PAST_PHOTOS,
    "people.camera-comfort": CAMERA_SHY,
    "event.date-flexible": ALSO,
    "event.venues": at("places", "Both in one place"),
    "event.guest-count": ALSO,
    "event.timeline": SAID_OF_TIME,
    "event.traditions": at("matters", "Traditions"),
    "event.party-family": at("gently", "Family"),
    "event.vendors": VENDORS,
    "event.first-look": at("timeline", "First look"),
    "event.must-haves": must("Must-have photos"),
    "event.vibe": at("feel", "Mood"),
    "priorities.photos-for": PHOTOS_FOR,
    "priorities.style": CALL_STYLE,
    "priorities.coverage": COVERAGE,
    "priorities.second-shooter": ALSO,
    "priorities.engagement": ALSO,
    "priorities.film": ALSO,
    "priorities.albums": ALSO,
  },
  celebrations: {
    "people.guest-of-honor": at("people", "Guest of honor"),
    "people.milestone-meaning": at("matters", "What it means to them"),
    "people.looking-forward": ALSO,
    "people.biggest-stress": ALSO,
    "people.vips": at("people", "Who to know by name"),
    "people.court-size": at("people", "Court"),
    "people.family-dynamics": at("gently", "Family"),
    "people.camera-comfort": CAMERA_SHY,
    "people.past-photos": PAST_PHOTOS,
    "event.date-flexibility": ALSO,
    "event.venues": at("places", "Where"),
    "event.guest-count": ALSO,
    "event.timeline": SAID_OF_TIME,
    "event.service-photo-rules": at("gently", "At the ceremony"),
    "event.traditions": at("matters", "Traditions"),
    "event.surprises": must("Special moments"),
    "event.languages": at("runs", "Languages"),
    "event.vendors": VENDORS,
    "priorities.photo-use": PHOTOS_FOR,
    "priorities.must-have-moments": must("Top three moments"),
    "priorities.family-portraits": list("family", "Family photos"),
    "priorities.coverage": COVERAGE,
    "priorities.pre-event-portraits": ALSO,
    "priorities.second-shooter": ALSO,
    "priorities.social-selects": ALSO,
    "priorities.style": CALL_STYLE,
    "priorities.albums-prints": ALSO,
  },
  family: {
    "people.who-in-photos": at("people", "In the photos"),
    "people.due-date": ALSO,
    "people.kids-ages": at("people", "Kids' ages"),
    "people.personalities": IN_A_FEW_WORDS,
    "people.temperament": at("gently", "With someone new"),
    "people.camera-shy": CAMERA_SHY,
    "people.this-stage": at("matters", "What to remember"),
    "people.past-photos": PAST_PHOTOS,
    "people.worries": ALSO,
    "event.date-window": ALSO,
    "event.weeks-along": at("gently", "Weeks along"),
    "event.home-or-location": at("places", "Where"),
    "event.location-ideas": at("places", "Ideas for places"),
    "event.time-of-day": TIME_OF_DAY,
    "event.naps-and-feeding": at("gently", "Feeding and sleep"),
    "event.comfort-pacing": at("gently", "Health and pacing"),
    "event.wardrobe-help": at("looks", "Outfits"),
    "event.heirlooms": must("Heirlooms"),
    "priorities.photo-use": PHOTOS_FOR,
    "priorities.posed-or-candid": CALL_STYLE,
    "priorities.editing-style": CALL_STYLE,
    "priorities.must-have-shots": must("Must-have photos"),
    "priorities.session-length": COVERAGE,
    "priorities.needed-by": DEADLINE,
    "priorities.first-year-series": ALSO,
    "priorities.prints-albums": ALSO,
    "priorities.sharing-limits": at("gently", "Rather not be online"),
  },
  individual: {
    "people.what-you-do": at("people", "What they do"),
    "people.whats-next": ALSO,
    "people.in-a-few-words": IN_A_FEW_WORDS,
    "people.proud-of": at("matters", "Proudest of"),
    "people.agency-status": ALSO,
    "people.camera-comfort": CAMERA_SHY,
    "people.past-photos": PAST_PHOTOS,
    "people.plan-around": at("gently", "Pacing and access"),
    "event.date-or-deadline": DEADLINE,
    "event.studio-or-outdoor": at("places", "Where"),
    "event.meaningful-spots": at("places", "Ideas for places"),
    "event.permit-locations": at("places", "Permit"),
    "event.outfit-changes": at("looks", "Outfits"),
    "event.cap-and-gown": at("looks", "Cap and gown"),
    "event.who-is-joining": at("people", "Joining them"),
    "event.hair-makeup": at("looks", "Hair and makeup"),
    "event.vibe": at("feel", "Mood"),
    "priorities.photo-purpose": PHOTOS_FOR,
    "priorities.where-used": at("matters", "Where they'll be used"),
    "priorities.references": REFERENCES,
    "priorities.style": CALL_STYLE,
    "priorities.concept": at("feel", "Concept"),
    "priorities.retouching-level": at("looks", "Retouching"),
    "priorities.session-length": COVERAGE,
    "priorities.turnaround": DEADLINE,
    "priorities.prints": ALSO,
  },
  business: {
    "people.business-overview": at("people", "What they do"),
    "people.target-customer": at("matters", "Who the photos should reach"),
    "people.brand-personality": at("feel", "The brand"),
    "people.decision-maker": ALSO,
    "people.sign-off": at("people", "Signs off on the photos"),
    "people.project-stress": ALSO,
    "people.past-shoots": PAST_PHOTOS,
    "people.camera-comfort": CAMERA_SHY,
    "event.shoot-type": at("runs", "Shooting"),
    "event.volume": at("runs", "How many"),
    "event.property-size": at("runs", "Size of the property"),
    "event.shoot-date": ALSO,
    "event.deadline": DEADLINE,
    "event.location": at("places", "Where"),
    "event.access": at("places", "Getting in"),
    "event.team-scheduling": at("runs", "Scheduling"),
    "event.space-prep": at("runs", "Getting the space ready"),
    "priorities.end-use": PHOTOS_FOR,
    "priorities.usage-rights": ALSO,
    "priorities.brand-guidelines": at("feel", "Brand guidelines"),
    "priorities.background": at("looks", "Background"),
    "priorities.retouching": at("looks", "Retouching"),
    "priorities.match-existing": at("looks", "To match"),
    "priorities.social-extras": ALSO,
    "priorities.listing-extras": ALSO,
    "priorities.recurring": ALSO,
  },
  "live-events": {
    "people.your-role": at("people", "Their role"),
    "people.organization": at("people", "Organization"),
    "people.audience": at("people", "The crowd"),
    "people.key-people": at("people", "People not to miss"),
    "people.decision-maker": ALSO,
    "people.on-site-contact": at("people", "On-site contact"),
    "people.photo-approval": at("gently", "Approval before posting"),
    "people.opt-outs": at("gently", "Not to be photographed"),
    "people.biggest-worry": ALSO,
    "event.single-or-multi-day": at("timeline", "More than one day"),
    "event.venue": at("places", "Where"),
    "event.run-of-show": at("timeline", "Run of show"),
    "event.attendance": ALSO,
    "event.access": at("runs", "Access"),
    "event.restrictions": at("gently", "Photo rules"),
    "event.lighting": at("runs", "The light"),
    "event.credentials": at("runs", "Press credentials"),
    "event.recurring": ALSO,
    "priorities.photo-use": PHOTOS_FOR,
    "priorities.must-have-shots": must("Must-have photos"),
    "priorities.candid-or-posed": CALL_STYLE,
    "priorities.past-coverage": PAST_PHOTOS,
    "priorities.coverage-hours": COVERAGE,
    "priorities.same-day-selects": ALSO,
    "priorities.gallery-turnaround": DEADLINE,
    "priorities.second-shooter": ALSO,
    "priorities.add-ons": ALSO,
  },
};

// The questions a service's guide asks in place of its family's, or beside them.
export const SERVICE_CALL_HOMES: Partial<Record<ServiceSlug, Record<string, Entry>>> = {
  "wedding-films": {
    "film.lead": at("runs", "Who leads"),
    "film.length": at("runs", "Length of the film"),
    "film.audio": at("runs", "Sound"),
    "film.drone": at("runs", "Would like drone shots"),
    "film.raw-footage": ALSO,
    "film.watch": at("matters", "Where they'll watch it"),
  },
  "engagements-couples": {
    "people.how-met": ALSO,
    "people.describe-each-other": IN_A_FEW_WORDS,
    "people.this-season": ALSO,
    "people.surprise-partner": at("gently", "Their partner"),
    "people.camera-comfort": CAMERA_SHY,
    "people.past-photos": PAST_PHOTOS,
    "priorities.photos-for": PHOTOS_FOR,
    "priorities.style": CALL_STYLE,
    "priorities.session-length": COVERAGE,
    "priorities.image-count": ALSO,
    "priorities.wedding-coverage": ALSO,
    "priorities.albums": ALSO,
    "event.occasion": at("matters", "The session is for"),
    "event.wedding-date": ALSO,
    "event.location": at("places", "Ideas for places"),
    "event.time-of-day": TIME_OF_DAY,
    "event.outfits": at("looks", "Outfits"),
    "event.extras": at("people", "Joining them"),
    "event.proposal-plan": at("runs", "The plan"),
  },
};

// A call question's home in the guide for a service (the general one for none),
// or undefined for a key that guide's table doesn't name.
export function callHome(serviceType: string | undefined, key: string): Entry | undefined {
  const slug = knownService(serviceType);
  const tables = [EVERY_CALL, (slug && SERVICE_CALL_HOMES[slug]) ?? {}, CALL_HOMES[slug ? SERVICE_FAMILY[slug] : "general"]];
  return tables.find((homes) => Object.hasOwn(homes, key))?.[key];
}

// What a call's answer reads under when nothing says what was asked.
export const EARLIER_QUESTION = "An earlier question";

// One answer from a call as the plan and the brief read it: the question it was
// typed under, the answer, its home, and whether the question was written for
// this client alone: the tailored ones, what they asked him, and one no guide
// asks any more. The AI that writes those knows the budget, so they are read
// for any word about money, and the rest for an amount. `key` is what it's saved
// under (src/lib/discovery-guides.ts).
export type CallAnswer = { key: string; ask: string; answer: string; home: Home; oneClients: boolean };

// Every answer from a call that may be read out, in the guide's order, then the
// ones it doesn't ask. Never one kept about money, or a blank. A question whose
// words have changed since goes with the ones the guide doesn't ask, under the
// words it was typed under.
export function callAnswers(
  call: { answers?: Record<string, string>; asked?: Record<string, string> } | undefined,
  serviceType: string | undefined,
): CallAnswer[] {
  const typed = call?.answers ?? {};
  const asks = new Map(guideQuestions(discoveryGuide(serviceType)).map((q) => [answerKey(q.section, q.question), q.question.ask]));
  const keys = [...asks.keys(), ...Object.keys(typed).filter((key) => !asks.has(key))];
  return keys.flatMap((key) => {
    const answer = Object.hasOwn(typed, key) && typeof typed[key] === "string" ? typed[key].trim() : "";
    if (!answer || key.startsWith(MONEY_SECTION)) return [];
    const now = asks.get(key);
    const then = call?.asked?.[key]?.trim();
    const listed = now !== undefined && (!then || then === now);
    const home = listed ? callHome(serviceType, key) : undefined;
    if (home === NEVER) return [];
    return [
      {
        key,
        ask: then || now || EARLIER_QUESTION,
        answer,
        home: home ?? ALSO,
        oneClients: !listed || key === THEIR_QUESTIONS,
      },
    ];
  });
}
