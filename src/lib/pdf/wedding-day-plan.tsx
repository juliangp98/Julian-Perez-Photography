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
  coupleNames,
  Field,
  FOREGROUND,
  MUTED,
  PageFooter,
  SectionHeader,
  styles,
  type Answers,
} from "./parts";

const BORDER = "#e7e4dd";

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
  tableColEvent: {
    width: "60%",
    fontSize: 9,
    color: MUTED,
  },
  tableColTime: {
    width: "40%",
    fontSize: 9,
    color: MUTED,
  },
  tableEventVal: {
    width: "60%",
    fontSize: 10,
    color: FOREGROUND,
  },
  tableTimeVal: {
    width: "40%",
    fontSize: 10,
    color: FOREGROUND,
    fontWeight: 500,
  },
  // Checklist
  checkItem: {
    flexDirection: "row",
    marginBottom: 4,
  },
  checkbox: {
    width: 10,
    height: 10,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: 1,
    marginRight: 8,
    marginTop: 1,
  },
  checkboxChecked: {
    width: 10,
    height: 10,
    borderWidth: 1,
    borderColor: ACCENT,
    backgroundColor: ACCENT,
    borderRadius: 1,
    marginRight: 8,
    marginTop: 1,
  },
  checkLabel: {
    fontSize: 10,
    color: FOREGROUND,
    flex: 1,
    lineHeight: 1.5,
  },
  // Notes
  noteBlock: {
    backgroundColor: "#f8f7f4",
    padding: 12,
    borderRadius: 4,
    marginTop: 8,
    marginBottom: 12,
  },
  noteText: {
    fontSize: 10,
    color: FOREGROUND,
    lineHeight: 1.6,
  },
});

function CheckItem({
  label,
  checked = false,
}: {
  label: string;
  checked?: boolean;
}) {
  return (
    <View style={s.checkItem}>
      <View style={checked ? s.checkboxChecked : s.checkbox} />
      <Text style={s.checkLabel}>{label}</Text>
    </View>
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
        <Text style={styles.coverBrand}>Julian Perez Photography</Text>
        <View style={styles.coverRule} />
        <Text style={styles.coverTitle}>Wedding Day Plan</Text>
        {coupleName && <Text style={styles.coverMeta}>{coupleName}</Text>}
        {eventDate && <Text style={styles.coverMeta}>{eventDate}</Text>}
        {ceremonyVenue && <Text style={styles.coverMeta}>{ceremonyVenue}</Text>}
      </Page>

      {/* ── Couple, Style & Engagement ── */}
      <Page size="LETTER" style={styles.page}>
        <SectionHeader title="The Couple" />
        <Field label="Names" value={coupleName} />
        <Field label="Pronouns" value={a(answers, "partnerPronouns")} />
        <Field label="Email" value={a(answers, "email")} />
        <Field label="Phone" value={a(answers, "phone")} />
        <Field label="Instagram" value={a(answers, "instagram")} />

        <SectionHeader title="Photography Style" />
        <Field label="Preferred style" value={a(answers, "stylePreference")} />
        <Field label="Style notes" value={a(answers, "stylePreferenceOther")} />
        <Field label="Mood / vibe" value={a(answers, "vibe")} />

        {a(answers, "engagementWanted") && (
          <>
            <SectionHeader title="Engagement Session" />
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
          </>
        )}
        <PageFooter pageLabel="Couple & Style" />
      </Page>

      {/* ── Page 2: Timeline ── */}
      {timeline.length > 0 && (
        <Page size="LETTER" style={styles.page}>
          <SectionHeader title="Timeline" />
          <View style={s.tableHeader}>
            <Text style={s.tableColEvent}>Event</Text>
            <Text style={s.tableColTime}>Time</Text>
          </View>
          {timeline.map(([event, time]) => (
            <View key={event} style={s.tableRow}>
              <Text style={s.tableEventVal}>{event}</Text>
              <Text style={s.tableTimeVal}>{time}</Text>
            </View>
          ))}
          {a(answers, "timelineNotes") && (
            <View style={s.noteBlock}>
              <Text style={{ fontSize: 9, color: MUTED, marginBottom: 4 }}>
                Timeline notes
              </Text>
              <Text style={s.noteText}>
                {a(answers, "timelineNotes")}
              </Text>
            </View>
          )}
          <PageFooter pageLabel="Timeline" />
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
        <PageFooter pageLabel="Venues & Logistics" />
      </Page>

      {/* ── Page 4: Shot Preferences — Details & Getting Ready ── */}
      <Page size="LETTER" style={styles.page}>
        <SectionHeader title="Shot Preferences: Details & Getting Ready" />

        {detailPhotos.length > 0 && (
          <View style={{ marginBottom: 16 }}>
            <Text
              style={{ fontSize: 9, color: MUTED, marginBottom: 8 }}
            >
              Detail photos to prioritize
            </Text>
            {detailPhotos.map((item) => (
              <CheckItem key={item} label={item} checked />
            ))}
          </View>
        )}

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

        <PageFooter pageLabel="Details & Getting Ready" />
      </Page>

      {/* ── Page 5: Shot Preferences — Ceremony & Reception ── */}
      <Page size="LETTER" style={styles.page}>
        <SectionHeader title="Shot Preferences: Ceremony & Reception" />

        {ceremonyMoments.length > 0 && (
          <View style={{ marginBottom: 16 }}>
            <Text
              style={{ fontSize: 9, color: MUTED, marginBottom: 8 }}
            >
              Ceremony moments to prioritize
            </Text>
            {ceremonyMoments.map((item) => (
              <CheckItem key={item} label={item} checked />
            ))}
          </View>
        )}

        {receptionMoments.length > 0 && !isMini && (
          <View style={{ marginBottom: 16 }}>
            <Text
              style={{ fontSize: 9, color: MUTED, marginBottom: 8 }}
            >
              Reception moments to prioritize
            </Text>
            {receptionMoments.map((item) => (
              <CheckItem key={item} label={item} checked />
            ))}
          </View>
        )}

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

        <PageFooter pageLabel="Ceremony & Reception" />
      </Page>

      {/* ── Page 6: Family Portraits (skip if no formal portraits) ── */}
      {!isMini && !noFamilyPortraits && familyGroupings.length > 0 && (
        <Page size="LETTER" style={styles.page}>
          <SectionHeader title="Family Portraits" />
          <Text style={{ fontSize: 9, color: MUTED, marginBottom: 12 }}>
            {familyPlanned}
          </Text>
          {familyGroupings.map((grouping) => (
            <CheckItem key={grouping} label={grouping} />
          ))}
          {a(answers, "familyPortraitNotes") && (
            <View style={s.noteBlock}>
              <Text style={{ fontSize: 9, color: MUTED, marginBottom: 4 }}>
                Notes
              </Text>
              <Text style={s.noteText}>
                {a(answers, "familyPortraitNotes")}
              </Text>
            </View>
          )}
          <PageFooter pageLabel="Family Portraits" />
        </Page>
      )}

      {/* ── Vendors & Coordination (skip if none provided) ── */}
      {!isMini && vendorEntries.length > 0 && (
        <Page size="LETTER" style={styles.page}>
          <SectionHeader title="Vendors & Coordination" />
          {a(answers, "bookedVendors") && (
            <Text style={{ fontSize: 9, color: MUTED, marginBottom: 12 }}>
              Booked so far: {aList(answers, "bookedVendors").join(", ")}
            </Text>
          )}
          {vendorEntries.map(([label, value]) => (
            <Field key={label} label={label} value={value} />
          ))}
          <PageFooter pageLabel="Vendors & Coordination" />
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

        <PageFooter pageLabel="Notes" />
      </Page>
    </Document>
  );
}
