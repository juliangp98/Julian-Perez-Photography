// Wedding Day Plan — branded PDF generated from questionnaire answers.
//
// Uses @react-pdf/renderer to produce a multi-page PDF for the couple, with a
// page of what they said they want first. It's made by itself the moment their
// answers come in and nobody reads it before they do, so it's given their
// answers and nothing else: what came from the call goes on Julian's own shoot
// plan (./shoot-plan.tsx). The PDF is attached to the questionnaire email and
// downloadable from the success screen.

import { Document, Page, StyleSheet, View } from "@react-pdf/renderer";
import type { ReactNode } from "react";
import { familyGroupings } from "@/lib/family-groupings";
import { formatClock } from "@/lib/field-format";
import {
  a,
  ACCENT,
  aList,
  BORDER,
  CheckItem,
  coupleNames,
  Cover,
  Field,
  fitsAPage,
  ListLabel,
  PageFooter,
  Room,
  ROOM,
  RUNS_ON,
  Section,
  SectionHeader,
  styles,
  WhatYouToldMe,
  type Answers,
} from "./parts";
import { Text } from "./text";

// The timeline's two columns, in points.
const EVENT_WIDTH = 310;
const TIME_WIDTH = 206;

const s = StyleSheet.create({
  // Timeline table
  tableRow: {
    flexDirection: "row",
    borderBottomWidth: 0.5,
    borderBottomColor: BORDER,
    paddingVertical: 6,
  },
  tableHeader: {
    flexDirection: "row",
    borderBottomWidth: 1.5,
    borderBottomColor: ACCENT,
    paddingBottom: 4,
    marginBottom: 2,
  },
  // Notes
  noteBlock: {
    backgroundColor: "#f8f7f4",
    paddingTop: 12,
    paddingHorizontal: 12,
    borderRadius: 4,
    marginTop: 8,
  },
});

// A note on the list above it, in a box that runs on with it.
function NoteBlock({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <>
      <Room points={ROOM.label + 12} />
      <View style={s.noteBlock}>
        <Text style={styles.label}>{label}</Text>
        <Text style={[styles.value, { paddingBottom: 12 }]} {...RUNS_ON}>
          {value}
        </Text>
      </View>
    </>
  );
}

// The picks from one of the form's lists, each ticked, under the list's name.
function Picks({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <>
      <ListLabel>{label}</ListLabel>
      {items.map((item, i) => (
        <CheckItem key={i} label={item} checked gap={i === items.length - 1 ? 16 : 4} />
      ))}
    </>
  );
}

// A page of the plan, drawn only when one of the questions it holds was
// answered, so a title never stands on an empty one.
function PlanPage({ title, part, holds, answers, children }: { title: string; part: string; holds: string[]; answers: Answers; children: ReactNode }) {
  if (!holds.some((id) => a(answers, id))) return null;
  return (
    <Page size="LETTER" style={styles.page}>
      <SectionHeader title={title} />
      {children}
      <PageFooter part={part} />
    </Page>
  );
}
const VENUES = [
  "gettingReadyAddress",
  "partnerGettingReadyAddress",
  "venueName",
  "venueAddress",
  "ceremonyIndoorOutdoor",
  "ceremonyType",
  "expectedCeremonyLength",
  "weatherBackup",
  "weatherBackupOther",
  "ceremonyRestrictions",
  "cocktailHourLocation",
];
const VENUES_OF_A_RECEPTION = ["receptionVenue", "guestCount", "vendorMeals"];
const DETAILS = [
  "detailPhotos",
  "gettingReady",
  "partnerGettingReady",
  "essentialsSecondShooter",
  "firstLook",
  "firstLookWith",
  "weddingParty",
];
const RECEPTION = [
  "specialDances",
  "speeches",
  "cakeCutting",
  "specialEntrance",
  "sunsetPortraits",
  "formalExit",
  "formalExitDescription",
];
const NOTES = [
  "additionalReception",
  "sharingConsent",
  "sharingChannels",
  "sharingPhotoTypes",
  "sharingLimits",
  "sharingNotes",
  "anythingElse",
];
const ELOPEMENT = ["elopementWitnesses", "elopementPortraitTime", "elopementOutfitChange"];

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------

export function WeddingDayPlan({ answers }: { answers: Answers }) {
  const coupleName = coupleNames(answers);
  const eventDate = a(answers, "eventDate");
  const ceremonyVenue = a(answers, "venueName");
  const isMini = a(answers, "package") === "Mini";

  // Timeline entries
  const timeline: [string, string][] = [
    ["Photo / video start", formatClock(a(answers, "photoStartTime"))],
    ["Getting ready", formatClock(a(answers, "gettingReadyTime"))],
    ["First look / first touch", formatClock(a(answers, "firstLookTime"))],
    ["Ceremony", formatClock(a(answers, "ceremonyStartTime"))],
    ["Cocktail hour", formatClock(a(answers, "cocktailHourTime"))],
    ["Reception", formatClock(a(answers, "receptionStartTime"))],
    ["Sunset session", formatClock(a(answers, "sunsetTime"))],
    ["Sendoff", formatClock(a(answers, "sendoffTime"))],
  ].filter(([, time]) => time) as [string, string][];

  // Shot preferences
  const detailPhotos = aList(answers, "detailPhotos");

  // Family portrait info
  const familyPlanned = a(answers, "familyPortraitsPlanned");
  const groupings = familyGroupings(answers);

  // Vendor contacts — render only the types the couple actually filled in.
  const vendorEntries: [string, string][] = (
    [
      ["Planner / coordinator", a(answers, "plannerInfo")],
      ["Videographer", a(answers, "videographerInfo")],
      ["DJ / band", a(answers, "djInfo")],
      ["Florist", a(answers, "floristInfo")],
      ["Caterer", a(answers, "catererInfo")],
      ["Hair & makeup", a(answers, "hmuaInfo")],
      ["Officiant", a(answers, "officiantInfo")],
      ["Venue coordinator", a(answers, "venueCoordinatorInfo")],
      ["Other vendors", a(answers, "otherVendors")],
    ] as [string, string][]
  ).filter(([, v]) => v);

  // Multi-select answers flattened to comma lists for display.
  const weatherBackup = aList(answers, "weatherBackup").join(", ");
  const sharingChannels = aList(answers, "sharingChannels").join(", ");
  const sharingPhotoTypes = aList(answers, "sharingPhotoTypes").join(", ");

  // Inspiration uploads land as a JSON-encoded file array; surface the
  // count, since the files themselves came with the questionnaire.
  let inspirationCount = 0;
  try {
    const parsed = JSON.parse(a(answers, "inspirationFiles") || "[]");
    if (Array.isArray(parsed)) inspirationCount = parsed.length;
  } catch {
    inspirationCount = 0;
  }

  return (
    <Document>
      {/* ── Cover ── */}
      <Page size="LETTER" style={styles.coverPage}>
        <Cover title="Wedding Day Plan" lines={[coupleName, eventDate, ceremonyVenue]} />
      </Page>

      {/* ── What they want ── */}
      <WhatYouToldMe
        feel={[
          ["Style", a(answers, "stylePreference")],
          ["Notes on it", a(answers, "stylePreferenceOther")],
          ["Mood", a(answers, "vibe")],
        ]}
        matters={[
          ["Must-have photos", a(answers, "mustTakePhotos")],
          ["What's unique", a(answers, "uniqueElements")],
          ["Traditions", a(answers, "culturalElements")],
          ["Ceremony", a(answers, "ceremonyMoments")],
          ["Reception", isMini ? "" : a(answers, "receptionMoments")],
        ]}
      />

      {/* ── Couple & Engagement ── */}
      <Page size="LETTER" style={styles.page}>
        <SectionHeader title="The Couple" />
        <Field label="Names" value={coupleName} />
        <Field label="Pronouns" value={a(answers, "partnerPronouns")} />
        <Field label="Email" value={a(answers, "email")} />
        <Field label="Phone" value={a(answers, "phone")} />
        <Field label="Instagram" value={a(answers, "instagram")} />

        {a(answers, "engagementWanted") && (
          <Section title="Engagement Session">
            <Field
              label="Using the session?"
              value={a(answers, "engagementWanted")}
            />
            <Field
              label="Location ideas"
              value={a(answers, "engagementLocationIdeas")}
            />
            <Field
              label="Preferred timeframe"
              value={a(answers, "engagementTimeframe")}
            />
            <Field label="Notes" value={a(answers, "engagementNotes")} />
          </Section>
        )}
        <PageFooter part="The Couple" />
      </Page>

      {/* ── Timeline ── */}
      {timeline.length > 0 && (
        <Page size="LETTER" style={styles.page}>
          <SectionHeader title="Timeline" />
          <View style={s.tableHeader}>
            <Text style={[styles.label, { width: EVENT_WIDTH }]}>Event</Text>
            <Text style={[styles.label, { width: TIME_WIDTH }]}>Time</Text>
          </View>
          {timeline.map(([event, time]) => (
            <View key={event} style={s.tableRow} wrap={!fitsAPage(time, TIME_WIDTH)}>
              <Text style={[styles.value, { width: EVENT_WIDTH }]}>{event}</Text>
              <Text style={[styles.value, { width: TIME_WIDTH }]}>{time}</Text>
            </View>
          ))}
          <NoteBlock label="Timeline notes" value={a(answers, "timelineNotes")} />
          <PageFooter part="Timeline" />
        </Page>
      )}

      {/* ── Venues & Logistics ── */}
      <PlanPage
        title="Venues & Logistics"
        part="Venues & Logistics"
        holds={isMini ? VENUES : [...VENUES, ...VENUES_OF_A_RECEPTION]}
        answers={answers}
      >
        <Field
          label="Getting-ready location"
          value={a(answers, "gettingReadyAddress")}
        />
        <Field
          label="Partner getting-ready"
          value={a(answers, "partnerGettingReadyAddress")}
        />
        <Field label="Ceremony venue" value={a(answers, "venueName")} />
        <Field
          label="Ceremony venue address"
          value={a(answers, "venueAddress")}
        />
        <Field
          label="Indoor / outdoor"
          value={a(answers, "ceremonyIndoorOutdoor")}
        />
        <Field label="Ceremony type" value={a(answers, "ceremonyType")} />
        <Field
          label="Expected ceremony length"
          value={a(answers, "expectedCeremonyLength")}
        />
        <Field label="Weather backup" value={weatherBackup} />
        <Field
          label="Weather backup notes"
          value={a(answers, "weatherBackupOther")}
        />
        <Field
          label="Ceremony restrictions"
          value={a(answers, "ceremonyRestrictions")}
        />
        <Field
          label="Cocktail hour location"
          value={a(answers, "cocktailHourLocation")}
        />
        {!isMini && (
          <>
            <Field
              label="Reception venue"
              value={a(answers, "receptionVenue")}
            />
            <Field label="Guest count" value={a(answers, "guestCount")} />
            <Field
              label="Vendor meals provided"
              value={a(answers, "vendorMeals")}
            />
          </>
        )}
      </PlanPage>

      {/* ── Shot Preferences: Details & Getting Ready ── */}
      <PlanPage
        title="Shot Preferences: Details & Getting Ready"
        part="Details & Getting Ready"
        holds={DETAILS}
        answers={answers}
      >
        <Picks label="Detail photos to prioritize" items={detailPhotos} />

        <Field
          label="Getting-ready coverage"
          value={a(answers, "gettingReady")}
        />
        <Field
          label="Partner getting-ready coverage"
          value={a(answers, "partnerGettingReady")}
        />
        <Field
          label="Essentials second shooter"
          value={a(answers, "essentialsSecondShooter")}
        />
        <Field label="First look / first touch" value={a(answers, "firstLook")} />
        <Field label="First look with" value={a(answers, "firstLookWith")} />
        <Field
          label="Wedding party"
          value={a(answers, "weddingParty")}
        />
      </PlanPage>

      {/* ── Shot Preferences: Reception (nothing of it on a Mini) ── */}
      {!isMini && (
        <PlanPage
          title="Shot Preferences: Ceremony & Reception"
          part="Ceremony & Reception"
          holds={RECEPTION}
          answers={answers}
        >
          <Field label="Special dances" value={a(answers, "specialDances")} />
          <Field label="Speeches / toasts" value={a(answers, "speeches")} />
          <Field label="Cake cutting" value={a(answers, "cakeCutting")} />
          <Field label="Special entrance" value={a(answers, "specialEntrance")} />
          <Field label="Sunset portraits" value={a(answers, "sunsetPortraits")} />
          <Field label="Formal exit" value={a(answers, "formalExit")} />
          <Field label="Sendoff details" value={a(answers, "formalExitDescription")} />
        </PlanPage>
      )}

      {/* ── Family Portraits (skip if no formal portraits) ── */}
      {!isMini && groupings.length > 0 && (
        <Page size="LETTER" style={styles.page}>
          <SectionHeader title="Family Portraits" />
          {familyPlanned ? <ListLabel>{familyPlanned}</ListLabel> : null}
          {groupings.map((grouping, i) => (
            <CheckItem key={i} label={grouping} />
          ))}
          <NoteBlock label="Notes" value={a(answers, "familyPortraitNotes")} />
          <PageFooter part="Family Portraits" />
        </Page>
      )}

      {/* ── Vendors & Coordination (skip if none provided) ── */}
      {!isMini && vendorEntries.length > 0 && (
        <Page size="LETTER" style={styles.page}>
          <SectionHeader title="Vendors & Coordination" />
          {a(answers, "bookedVendors") && (
            <ListLabel>{`Booked so far: ${aList(answers, "bookedVendors").join(", ")}`}</ListLabel>
          )}
          {vendorEntries.map(([label, value]) => (
            <Field key={label} label={label} value={value} />
          ))}
          <PageFooter part="Vendors & Coordination" />
        </Page>
      )}

      {/* ── Notes & Special Requests ── */}
      <PlanPage
        title="Notes & Special Requests"
        part="Notes"
        holds={[...NOTES, ...(inspirationCount > 0 ? ["inspirationFiles"] : []), ...(isMini ? ELOPEMENT : [])]}
        answers={answers}
      >
        <Field
          label="Additional reception notes"
          value={a(answers, "additionalReception")}
        />
        <Field
          label="Photo-sharing consent"
          value={a(answers, "sharingConsent")}
        />
        <Field label="Sharing: channels OK" value={sharingChannels} />
        <Field label="Sharing: photo types OK" value={sharingPhotoTypes} />
        <Field label="Sharing: limits" value={a(answers, "sharingLimits")} />
        <Field label="Sharing: notes" value={a(answers, "sharingNotes")} />
        {inspirationCount > 0 && (
          <Field
            label="Inspiration files"
            value={`${inspirationCount} uploaded with the questionnaire`}
          />
        )}
        <Field label="Anything else" value={a(answers, "anythingElse")} />

        {/* A Mini's answers about an elopement, and the space over them, which
            alone could run on to a page with nothing else on it. */}
        {isMini && ELOPEMENT.some((id) => a(answers, id)) && (
          <>
            <View style={{ marginTop: 16 }} />
            <Field
              label="Guests attending"
              value={a(answers, "elopementWitnesses")}
            />
            <Field
              label="Portrait time"
              value={a(answers, "elopementPortraitTime")}
            />
            <Field
              label="Outfit change"
              value={a(answers, "elopementOutfitChange")}
            />
          </>
        )}
      </PlanPage>
    </Document>
  );
}
