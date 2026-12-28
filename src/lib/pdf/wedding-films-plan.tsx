// Wedding Films Plan — branded PDF generated from the wedding-films
// questionnaire answers. Parallel to `wedding-day-plan.tsx`, scoped to
// the questions a videographer actually needs at production time
// (lead-role, ceremony audio setup, multi-cam ceremony length,
// interview prep, music selections, drone permissions). Attached to
// the questionnaire confirmation email and downloadable from the
// success screen.

import { Document, Page, Text } from "@react-pdf/renderer";
import { formatClock } from "@/lib/field-format";
import {
  a,
  aList,
  CheckItem,
  coupleNames,
  Cover,
  Field,
  PageFooter,
  Room,
  ROOM,
  RUNS_ON,
  Section,
  styles,
  type Answers,
} from "./parts";

// An answer with room to run on, under its label.
function Paragraph({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <>
      <Room points={ROOM.label} />
      <Text style={[styles.label, { marginTop: 4 }]}>{label}</Text>
      <Text style={[styles.value, { paddingBottom: 14 }]} {...RUNS_ON}>
        {value}
      </Text>
    </>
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
        <Cover
          title="Wedding Films Plan"
          lines={[
            coupleName,
            eventDate && `Wedding date: ${eventDate}`,
            venueName && `Venue: ${venueName}`,
            tier && `Coverage: ${tier}`,
          ]}
          note="Wedding Films planning summary, generated from your questionnaire answers. Bring this to the consult call so we can lock the lead-role decision, audio plan, and ceremony coverage strategy."
        />
      </Page>

      {/* Body */}
      <Page size="LETTER" style={styles.page}>
        <Section title="Coverage overview">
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
        </Section>

        <Section title="Ceremony">
          <Field label="Ceremony type" value={a(answers, "ceremonyType")} />
          <Field
            label="Expected length"
            value={a(answers, "expectedCeremonyLength")}
          />
          <Paragraph
            label="Cultural / multilingual elements"
            value={a(answers, "culturalElements")}
          />
        </Section>

        <Section title="Audio setup">
          {AUDIO_OPTIONS.map((opt) => (
            <CheckItem key={opt} label={opt} checked={audioFlags.includes(opt)} />
          ))}
          <Paragraph
            label="Notes on venue audio"
            value={a(answers, "audioNotes")}
          />
        </Section>

        {showDrone && (
          <Section title="Drone footage">
            <Field
              label="Venue allowance"
              value={a(answers, "droneAllowed")}
            />
          </Section>
        )}

        <Section title="Reception structure">
          <Paragraph label="Speakers" value={a(answers, "speakers")} />
          <Paragraph label="Dance order" value={a(answers, "danceOrder")} />
          <Paragraph
            label="Other special moments"
            value={a(answers, "specialReceptionElements")}
          />
        </Section>

        {showInterviews && (
          <Section title="Pre-wedding interview prep">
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
          </Section>
        )}

        <Section title="Music and tone">
          <Paragraph
            label="Songs you'd love to hear"
            value={a(answers, "musicLove")}
          />
          <Paragraph label="Songs to avoid" value={a(answers, "musicAvoid")} />
          <Field label="Mood keywords" value={a(answers, "vibe")} />
        </Section>

        <Section title="Sharing and delivery">
          <Field label="Sharing intent" value={a(answers, "sharingIntent")} />
          <Field
            label="Raw footage"
            value={a(answers, "rawFootageDelivery")}
          />
        </Section>

        <Section title="Vendor coordination">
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
        </Section>

        {a(answers, "anythingElse") && (
          <Section title="Anything else">
            <Text style={styles.value} {...RUNS_ON}>
              {a(answers, "anythingElse")}
            </Text>
          </Section>
        )}

        <PageFooter part="Wedding Films" />
      </Page>
    </Document>
  );
}
