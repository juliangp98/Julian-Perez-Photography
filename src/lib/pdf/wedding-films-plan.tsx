// Wedding Films Plan — branded PDF generated from the wedding-films
// questionnaire answers. Parallel to `wedding-day-plan.tsx`, scoped to
// the questions a videographer actually needs at production time
// (lead-role, ceremony audio setup, multi-cam ceremony length,
// interview prep, drone permissions), after a page of what the couple
// want it to feel like. Attached to
// the questionnaire confirmation email and downloadable from the
// success screen.

import { Document, Page } from "@react-pdf/renderer";
import { formatClock } from "@/lib/field-format";
import { getQuestionnaire } from "@/lib/questionnaires";
import { readSections } from "@/lib/retired-questions";
import {
  a,
  aList,
  CheckItem,
  coupleNames,
  Cover,
  Field,
  PageFooter,
  Paragraph,
  RUNS_ON,
  Section,
  styles,
  WhatYouToldMe,
  type Answers,
} from "./parts";
import { Text } from "./text";

// The boxes under "Audio setup" are the form's own choices, so one that's
// reworded there still finds its tick.
const audioChoices = () => {
  const form = getQuestionnaire("wedding-films");
  const asked = form && readSections(form).flatMap((s) => s.fields).find((f) => f.id === "audioSetup");
  return asked?.options ?? [];
};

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

      <WhatYouToldMe
        feel={[
          ["Mood", a(answers, "vibe")],
          ["Songs you love", a(answers, "musicLove")],
          ["Songs to avoid", a(answers, "musicAvoid")],
        ]}
        matters={[["What the film should say", showInterviews ? a(answers, "filmMessage") : ""]]}
      />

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
          {audioChoices().map((opt) => (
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
              label="Bridal-party interview wishlist"
              value={a(answers, "bridalPartyInterview")}
            />
            <Paragraph
              label="Sit-down scheduling preferences"
              value={a(answers, "interviewSchedulingPreference")}
            />
          </Section>
        )}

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
