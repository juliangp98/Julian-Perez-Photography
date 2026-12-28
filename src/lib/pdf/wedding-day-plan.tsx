// Wedding Day Plan — branded PDF generated from questionnaire answers.
//
// Uses @react-pdf/renderer to produce a multi-page PDF that Julian can print
// and hand to his second shooter, or share with the couple. The PDF is attached
// to the questionnaire email and downloadable from the success screen.

import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { formatClock } from "@/lib/field-format";
import {
  a,
  ACCENT,
  aList,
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
  type Answers,
} from "./parts";

const BORDER = "#e7e4dd";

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
  const ceremonyMoments = aList(answers, "ceremonyMoments");
  const receptionMoments = aList(answers, "receptionMoments");

  // Family portrait info
  const familyPlanned = a(answers, "familyPortraitsPlanned");
  const noFamilyPortraits = familyPlanned === "No formal family portraits";
  const brideName = a(answers, "fullName").split(" ")[0] || "Partner 1";
  const groomName = a(answers, "partnerFullName").split(" ")[0] || "Partner 2";
  const brideParents = a(answers, "brideParentsNames");
  const groomParents = a(answers, "groomParentsNames");
  const brideSiblings = a(answers, "brideSiblingsNames");
  const groomSiblings = a(answers, "groomSiblingsNames");
  const grandparents = a(answers, "grandparentsNames");
  const additionalGroupings = a(answers, "additionalFamilyGroupings");

  // Auto-generate grouping list
  const familyGroupings: string[] = [];
  if (brideParents) {
    familyGroupings.push(`Couple with ${brideParents}`);
    familyGroupings.push(`${brideName} with ${brideParents}`);
  }
  if (groomParents) {
    familyGroupings.push(`Couple with ${groomParents}`);
    familyGroupings.push(`${groomName} with ${groomParents}`);
  }
  if (brideParents && groomParents) {
    familyGroupings.push("Couple with both sets of parents");
  }
  if (brideSiblings) {
    familyGroupings.push(`Couple with ${brideName}'s siblings (${brideSiblings})`);
  }
  if (groomSiblings) {
    familyGroupings.push(`Couple with ${groomName}'s siblings (${groomSiblings})`);
  }
  if (grandparents) {
    for (const line of grandparents.split("\n").filter(Boolean)) {
      familyGroupings.push(`Couple with ${line.trim()}`);
    }
  }
  if (additionalGroupings) {
    for (const line of additionalGroupings.split("\n").filter(Boolean)) {
      familyGroupings.push(line.trim());
    }
  }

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
      {/* ── Page 1: Cover ── */}
      <Page size="LETTER" style={styles.coverPage}>
        <Cover title="Wedding Day Plan" lines={[coupleName, eventDate, ceremonyVenue]} />
      </Page>

      {/* ── Couple, Style & Engagement ── */}
      <Page size="LETTER" style={styles.page}>
        <SectionHeader title="The Couple" />
        <Field label="Names" value={coupleName} />
        <Field label="Pronouns" value={a(answers, "partnerPronouns")} />
        <Field label="Email" value={a(answers, "email")} />
        <Field label="Phone" value={a(answers, "phone")} />
        <Field label="Instagram" value={a(answers, "instagram")} />

        <Section title="Photography Style">
          <Field label="Preferred style" value={a(answers, "stylePreference")} />
          <Field label="Style notes" value={a(answers, "stylePreferenceOther")} />
          <Field label="Mood / vibe" value={a(answers, "vibe")} />
        </Section>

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
        <PageFooter part="Couple & Style" />
      </Page>

      {/* ── Page 2: Timeline ── */}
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

      {/* ── Page 3: Venues & Logistics ── */}
      <Page size="LETTER" style={styles.page}>
        <SectionHeader title="Venues & Logistics" />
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
        <Field
          label="Cultural / religious elements"
          value={a(answers, "culturalElements")}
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
        <PageFooter part="Venues & Logistics" />
      </Page>

      {/* ── Page 4: Shot Preferences — Details & Getting Ready ── */}
      <Page size="LETTER" style={styles.page}>
        <SectionHeader title="Shot Preferences: Details & Getting Ready" />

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
        <Field
          label="Must-take photos"
          value={a(answers, "mustTakePhotos")}
        />
        <Field
          label="Unique / cultural elements"
          value={a(answers, "uniqueElements")}
        />

        <PageFooter part="Details & Getting Ready" />
      </Page>

      {/* ── Page 5: Shot Preferences — Ceremony & Reception ── */}
      <Page size="LETTER" style={styles.page}>
        <SectionHeader title="Shot Preferences: Ceremony & Reception" />

        <Picks label="Ceremony moments to prioritize" items={ceremonyMoments} />
        {!isMini && <Picks label="Reception moments to prioritize" items={receptionMoments} />}

        {!isMini && (
          <>
            <Field
              label="Special dances"
              value={aList(answers, "specialDances").join(", ")}
            />
            <Field label="Speeches / toasts" value={a(answers, "speeches")} />
            <Field label="Cake cutting" value={a(answers, "cakeCutting")} />
            <Field
              label="Special entrance"
              value={a(answers, "specialEntrance")}
            />
            <Field
              label="Sunset portraits"
              value={a(answers, "sunsetPortraits")}
            />
            <Field label="Formal exit" value={a(answers, "formalExit")} />
            <Field
              label="Sendoff details"
              value={a(answers, "formalExitDescription")}
            />
          </>
        )}

        <PageFooter part="Ceremony & Reception" />
      </Page>

      {/* ── Page 6: Family Portraits (skip if no formal portraits) ── */}
      {!isMini && !noFamilyPortraits && familyGroupings.length > 0 && (
        <Page size="LETTER" style={styles.page}>
          <SectionHeader title="Family Portraits" />
          {familyPlanned ? <ListLabel>{familyPlanned}</ListLabel> : null}
          {familyGroupings.map((grouping, i) => (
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

      {/* ── Page 7: Notes & Special Requests ── */}
      <Page size="LETTER" style={styles.page}>
        <SectionHeader title="Notes & Special Requests" />
        <Field
          label="Additional reception notes"
          value={a(answers, "additionalReception")}
        />
        <Field label="How they found me" value={a(answers, "referral")} />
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

        {/* Elopement details for Mini */}
        {isMini && (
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

        <PageFooter part="Notes" />
      </Page>
    </Document>
  );
}
