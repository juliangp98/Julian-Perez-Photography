// Wedding Films Plan — branded PDF generated from the wedding-films
// questionnaire answers. Parallel to `wedding-day-plan.tsx`, scoped to
// the questions a videographer actually needs at production time
// (lead-role, ceremony audio setup, multi-cam ceremony length,
// interview prep, music selections, drone permissions). Attached to
// the questionnaire confirmation email and downloadable from the
// success screen.

import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { formatClock } from "@/lib/field-format";
import {
  a,
  ACCENT,
  aList,
  coupleNames,
  Field,
  FOREGROUND,
  PageFooter,
  SectionHeader,
  styles,
  type Answers,
} from "./parts";

const s = StyleSheet.create({
  paragraph: {
    fontSize: 10,
    color: FOREGROUND,
    lineHeight: 1.55,
    marginBottom: 8,
  },
  checkItem: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 4,
  },
  checkbox: {
    width: 9,
    height: 9,
    borderWidth: 1,
    borderColor: ACCENT,
    marginRight: 8,
  },
  checkboxChecked: {
    width: 9,
    height: 9,
    backgroundColor: ACCENT,
    marginRight: 8,
  },
  checkLabel: {
    fontSize: 10,
    color: FOREGROUND,
  },
});

function Paragraph({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <View style={{ marginBottom: 12 }}>
      <Text style={styles.label}>{label}</Text>
      <Text style={[s.paragraph, { marginTop: 4 }]}>{value}</Text>
    </View>
  );
}

const AUDIO_OPTIONS = [
  "Officiant available for a lapel mic",
  "Groom / partner available for a lapel mic",
  "DJ provides a board feed for reception speeches",
  "Live band performing (will need a separate mic plan)",
  "Acoustic ceremony only (no amplification)",
  "Outdoor ceremony (wind / ambient noise considerations)",
];

export function WeddingFilmsPlan({ answers }: { answers: Answers }) {
  const coupleName = coupleNames(answers);
  const eventDate = a(answers, "eventDate");
  const venueName = a(answers, "venueName");
  const tier = a(answers, "package");
  const audioFlags = aList(answers, "audioSetup");

  const interviewTiers = ["Story Film", "Cinematic", "Signature Film"];
  const droneTiers = ["Cinematic", "Signature Film"];
  const showInterviews = interviewTiers.includes(tier);
  const showDrone = droneTiers.includes(tier);

  return (
    <Document>
      {/* Cover */}
      <Page size="LETTER" style={styles.coverPage}>
        <Text style={styles.coverBrand}>Julian Perez Photography</Text>
        <View style={styles.coverRule} />
        <Text style={styles.coverTitle}>{coupleName || "Wedding Films Plan"}</Text>
        {eventDate && <Text style={styles.coverMeta}>Wedding date: {eventDate}</Text>}
        {venueName && <Text style={styles.coverMeta}>Venue: {venueName}</Text>}
        {tier && <Text style={styles.coverMeta}>Coverage: {tier}</Text>}
        <View style={{ marginTop: 32 }}>
          <Text style={[styles.coverMeta, { fontSize: 10 }]}>
            Wedding Films planning summary, generated from your questionnaire
            answers. Bring this to the consult call so we can lock the lead-role
            decision, audio plan, and ceremony coverage strategy.
          </Text>
        </View>
      </Page>

      {/* Body */}
      <Page size="LETTER" style={styles.page}>
        <SectionHeader title="Coverage overview" />
        <Field label="Couple" value={coupleName} />
        <Field label="Wedding date" value={eventDate} />
        <Field label="Venue" value={venueName} />
        <Field label="Venue address" value={a(answers, "venueAddress")} />
        <Field label="Tier" value={tier} />
        <Field
          label="Lead role"
          value={a(answers, "leadRolePreference")}
        />
        <Field
          label="Getting ready start"
          value={formatClock(a(answers, "gettingReadyTime"))}
        />
        <Field
          label="Ceremony start"
          value={formatClock(a(answers, "ceremonyStartTime"))}
        />
        <Field
          label="Reception end"
          value={formatClock(a(answers, "receptionEnd"))}
        />

        <SectionHeader title="Ceremony" />
        <Field label="Ceremony type" value={a(answers, "ceremonyType")} />
        <Field
          label="Expected length"
          value={a(answers, "expectedCeremonyLength")}
        />
        <Paragraph
          label="Cultural / multilingual elements"
          value={a(answers, "culturalElements")}
        />

        <SectionHeader title="Audio setup" />
        <View style={{ marginBottom: 12 }}>
          {AUDIO_OPTIONS.map((opt) => (
            <View key={opt} style={s.checkItem}>
              <View
                style={
                  audioFlags.includes(opt) ? s.checkboxChecked : s.checkbox
                }
              />
              <Text style={s.checkLabel}>{opt}</Text>
            </View>
          ))}
        </View>
        <Paragraph
          label="Notes on venue audio"
          value={a(answers, "audioNotes")}
        />

        {showDrone && (
          <>
            <SectionHeader title="Drone footage" />
            <Field
              label="Venue allowance"
              value={a(answers, "droneAllowed")}
            />
          </>
        )}

        <SectionHeader title="Reception structure" />
        <Paragraph label="Speakers" value={a(answers, "speakers")} />
        <Paragraph label="Dance order" value={a(answers, "danceOrder")} />
        <Paragraph
          label="Other special moments"
          value={a(answers, "specialReceptionElements")}
        />

        {showInterviews && (
          <>
            <SectionHeader title="Pre-wedding interview prep" />
            <Paragraph label="How you met" value={a(answers, "howWeMet")} />
            <Paragraph
              label="The proposal"
              value={a(answers, "proposalStory")}
            />
            <Paragraph
              label="What you want said in the film"
              value={a(answers, "filmMessage")}
            />
            <Paragraph
              label="Bridal-party interview wishlist"
              value={a(answers, "bridalPartyInterview")}
            />
            <Paragraph
              label="Sit-down scheduling preferences"
              value={a(answers, "interviewSchedulingPreference")}
            />
          </>
        )}

        <SectionHeader title="Music and tone" />
        <Paragraph
          label="Songs you'd love to hear"
          value={a(answers, "musicLove")}
        />
        <Paragraph label="Songs to avoid" value={a(answers, "musicAvoid")} />
        <Field label="Mood keywords" value={a(answers, "vibe")} />

        <SectionHeader title="Sharing and delivery" />
        <Field label="Sharing intent" value={a(answers, "sharingIntent")} />
        <Field
          label="Raw footage"
          value={a(answers, "rawFootageDelivery")}
        />

        <SectionHeader title="Vendor coordination" />
        <Paragraph
          label="Separate photographer (Solo bookings)"
          value={a(answers, "separatePhotographer")}
        />
        <Paragraph
          label="Planner / coordinator"
          value={a(answers, "plannerInfo")}
        />
        <Paragraph
          label="Venue day-of contact"
          value={a(answers, "venueCoordinatorInfo")}
        />

        {a(answers, "anythingElse") && (
          <>
            <SectionHeader title="Anything else" />
            <Text style={s.paragraph}>{a(answers, "anythingElse")}</Text>
          </>
        )}

        <PageFooter name="Julian Perez Photography · Wedding Films" pageLabel="Page 2" />
      </Page>
    </Document>
  );
}
