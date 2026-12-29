// The questions the questionnaires used to ask, by service, so an answer saved
// before one went still reads in words. Answers are saved by the question's
// name, and a form is the only place a live question's label is, so each one
// that goes is moved here with what a read-out needs of it: what it was called,
// the section it stood in, its kind and its choices, and its marks (about the
// booking, asked in confidence, about sharing online), which keep it from the
// same people as before. A name may be asked on one service and retired on
// another, and each keeps its own label.
//
// It's a list of its own, not a mark on a form's question. The form's page, its
// required questions, its drafts, the links between forms and the submit's
// check all walk a form's own sections, which nothing here is ever part of, so
// a retired question can't be shown or asked for, with no check to forget. Its
// type has no `required` and no rule to give it either. Only a read-out joins
// the two, through readSections.
//
// Names never change now: saved answers, drafts, emailed links and the plans
// are read by them. Several did once, in June 2026, and `became` says which
// question each of those is today: the plans print an answer in the place they
// have for its question, and no read-out shows one that was answered again. For
// the server, as the forms are.

import { inTodaysWords, type Field, type Questionnaire, type QuestionnaireSlug, type Section } from "./questionnaire-rules";

export type RetiredQuestion = Omit<
  Field,
  "required" | "showIf" | "named" | "reworded" | "placeholder" | "help" | "earlierHelp" | "accept" | "maxFiles" | "maxFileSizeMb"
> & {
  // The title of the section it stood in.
  section: string;
  // The name the same question has now, when only its name changed.
  became?: string;
};

const YES_NO = ["Yes", "No", "Not sure yet"];

export const RETIRED_QUESTIONS: Partial<Record<QuestionnaireSlug, readonly RetiredQuestion[]>> = {
  weddings: [
    {
      id: "moodVibe",
      section: "Your photography style",
      label: "Three words for the mood you want your photos to capture (optional)",
      type: "text",
      became: "vibe",
    },
    {
      id: "ceremonyVenue",
      section: "Ceremony",
      label: "Ceremony venue name and full address",
      type: "textarea",
      became: "venueName",
    },
    {
      id: "ceremonyLength",
      section: "Ceremony",
      label: "Expected ceremony length",
      type: "text",
      became: "expectedCeremonyLength",
    },
    // The Wedding Day Plan still has a line for each of these three.
    {
      id: "specialEntrance",
      section: "Reception",
      label: "Will you have an announced or special entrance?",
      type: "radio",
      options: YES_NO,
    },
    {
      id: "speeches",
      section: "Reception",
      label: "Will there be speeches or toasts?",
      type: "radio",
      options: YES_NO,
    },
    {
      id: "cakeCutting",
      section: "Reception",
      label: "Will there be a cake cutting?",
      type: "radio",
      options: YES_NO,
    },
  ],
  "wedding-films": [
    {
      id: "gettingReadyStart",
      section: "The day",
      label: "What time do you start getting ready?",
      type: "time",
      became: "gettingReadyTime",
    },
    {
      id: "ceremonyStart",
      section: "The day",
      label: "Ceremony start time",
      type: "time",
      became: "ceremonyStartTime",
    },
    {
      id: "moodKeywords",
      section: "Music and tone",
      label: "Three words that describe the feeling you want the film to leave",
      type: "text",
      became: "vibe",
    },
    {
      id: "plannerContact",
      section: "Vendor coordination",
      label: "Wedding planner / coordinator contact",
      type: "textarea",
      became: "plannerInfo",
    },
    {
      id: "venueContact",
      section: "Vendor coordination",
      label: "Venue day-of contact",
      type: "textarea",
      became: "venueCoordinatorInfo",
    },
  ],
  "engagements-couples": [
    {
      id: "partnerName",
      section: "About the two of you",
      label: "Your partner's name",
      type: "text",
      became: "partnerFullName",
    },
    {
      id: "howYouMet",
      section: "About the two of you",
      label: "How did you two meet? (one or two lines)",
      type: "textarea",
      became: "howWeMet",
    },
    {
      id: "timeOfDayPref",
      section: "Session planning",
      label: "Time of day preference",
      type: "radio",
      options: [
        "Golden hour (sunset)",
        "Blue hour (just after sunset)",
        "Daytime",
        "Soft morning light (6–9am)",
        "No preference",
      ],
      became: "timeOfDay",
    },
  ],
  "cultural-milestones": [
    {
      id: "ceremonyVenue",
      section: "Ceremony / religious service",
      label: "Ceremony / church name and full address",
      type: "textarea",
      became: "venueName",
    },
  ],
  "family-portraits": [
    {
      id: "petsJoining",
      section: "Your family",
      label: "Will any pets be joining?",
      type: "radio",
      options: ["Yes", "No", "Maybe"],
      became: "pets",
    },
    {
      id: "wardrobeConsult",
      section: "Wardrobe & looks",
      label: "Want a wardrobe consult ahead of the session?",
      type: "radio",
      options: ["Yes please", "I've got it handled"],
      became: "wardrobeHelp",
    },
  ],
  "family-celebrations": [
    {
      id: "venue",
      section: "About the celebration",
      label: "Venue name and full address",
      type: "textarea",
      became: "venueName",
    },
    {
      id: "secondShooter",
      section: "Coverage",
      label: "Adding the second-shooter add-on for broader coverage of a large group?",
      type: "radio",
      options: YES_NO,
      booking: true,
    },
  ],
  "corporate-community-events": [
    {
      id: "venue",
      section: "About the event",
      label: "Venue name and full address",
      type: "textarea",
      became: "venueName",
    },
  ],
  "concerts-performances": [
    {
      id: "venue",
      section: "About the show",
      label: "Venue name and full address",
      type: "textarea",
      became: "venueName",
    },
  ],
  "corporate-headshots": [
    {
      id: "wardrobeGuidance",
      section: "Look, branding & end use",
      label: "Want wardrobe guidance ahead of time?",
      type: "radio",
      options: YES_NO,
      became: "wardrobeHelp",
    },
  ],
};

// The questions a service's form no longer asks. None for a service without a
// form.
export function retiredOn(service: string): readonly RetiredQuestion[] {
  return Object.hasOwn(RETIRED_QUESTIONS, service) ? (RETIRED_QUESTIONS[service as QuestionnaireSlug] ?? []) : [];
}

// A form's sections as its answers are read back: each with the questions it no
// longer asks after the ones it does, and a section it doesn't have, or isn't
// showing, after the rest. For reading alone: what a form shows or asks for is
// its own `sections`.
export function readSections(form: Pick<Questionnaire, "slug" | "sections">): Section[] {
  const gone = retiredOn(form.slug);
  const from = (title: string): Field[] => gone.filter((question) => question.section === title);
  const shown = new Set(form.sections.map((section) => section.title));
  const others = new Set(gone.map((question) => question.section).filter((title) => !shown.has(title)));
  return [
    ...form.sections.map((section) => ({ ...section, fields: [...section.fields, ...from(section.title)] })),
    ...[...others].map((title) => ({ title, fields: from(title) })),
  ];
}

// The answers to read back: without one under a question's old name where the
// question was answered again under today's, since the later answer is the one
// that stands. It stays among the saved ones.
export function withoutReplaced<A extends Record<string, unknown>>(service: string, answers: A): A {
  const now: Record<string, unknown> = { ...answers };
  for (const { id, became } of retiredOn(service)) {
    if (became && [answers[became] ?? []].flat().some((v) => String(v).trim())) delete now[id];
  }
  return now as A;
}

// The same under the names their questions have now, for a plan, which prints
// each in the place it has for that question.
export function underTodaysNames<A extends Record<string, unknown>>(service: string, answers: A): A {
  const now: Record<string, unknown> = withoutReplaced(service, answers);
  for (const { id, became } of retiredOn(service)) {
    if (!became || !Object.hasOwn(now, id)) continue;
    now[became] = now[id];
    delete now[id];
  }
  return now as A;
}

// The answers as today's form would hold them, for a couple's plan: under
// today's names, and in today's words, which its tick boxes go by.
export const asAskedToday = <A extends Record<string, unknown>>(form: Pick<Questionnaire, "slug" | "sections">, answers: A): A =>
  inTodaysWords(form, underTodaysNames(form.slug, answers));
