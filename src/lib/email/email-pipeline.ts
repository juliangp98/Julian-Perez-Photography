// Pipeline email templates: starting drafts Julian picks, fills, edits and
// sends from a project. Pure and dependency-free (importable client-side by
// the compose UI). `{{token}}` placeholders are filled from the project; a
// token without a value (and a free-form `[bracket]` prompt) is left visible,
// and Compose won't send while anything in brackets remains. A line holding
// only an optional token (OPTIONAL_TOKENS) is left out when it has no value,
// and a paragraph holding a line of only an optional paragraph token
// (OPTIONAL_PARAGRAPH_TOKENS) is left out whole.
// Links are tokens, never "attached": an email from the site carries no
// attachments. Compose fills each link token as a marker that becomes a
// named link (src/lib/email/link-markers.ts), so a link mostly sits on its
// own line after a lead-in that doesn't repeat the link's words.

import type { ClientStatus } from "@/lib/client-status";

// Every {{token}} a template may use. emailTokens() (src/lib/email/
// email-tokens.ts) fills each of them from the project, and a spec checks the
// templates use no other.
export const EMAIL_TOKENS = [
  "firstName",
  "clientName",
  "projectName",
  "serviceNoun",
  "eventDate",
  "venue",
  "portalUrl",
  "questionnaireUrl",
  "inquireUrl",
  "discoveryCallUrl",
  "reviewUrl",
  "galleryReviewUrl",
  "filmReviewUrl",
  "proposalUrl",
  "contractUrl",
  "invoiceUrl",
  "invoiceDueDate",
  "highlightsUrl",
  "galleryUrl",
  "highlightFilmUrl",
  "filmUrl",
  "filmNext",
  "deliverables",
  "making",
  "makingProject",
  "timelineUrl",
  "packageName",
  "packagePrice",
  "packageInclusions",
  "addOns",
  "sampleGalleryUrl",
  "packagesUrl",
  "retainerPercent",
  "dateLine",
  "holdLine",
  "retainer",
  "paymentName",
  "paymentFor",
  "paymentSchedule",
  "bookedSessions",
  "paymentMethod",
  "paymentInstructions",
  "questionnaireNudge",
  "questionnaireLead",
  "questionnaireAsk",
  "planningCallUrl",
  "whatToWear",
] as const;
export type EmailToken = (typeof EMAIL_TOKENS)[number];

// Tokens a template puts on a line of their own, which is left out when the
// project has no value for them: the questionnaire line while it isn't back
// before the shoot, how to pay while an invoice is open, what to wear for a
// service that has tips (src/lib/what-to-wear.ts), the full film still to
// come, which leaves the highlight film's email once it's out or when the
// project owes none, and what's true of the hold on their date (holdLine in
// date-lines.ts), which a date never held, or already theirs, has none of.
export const OPTIONAL_TOKENS: readonly EmailToken[] = [
  "questionnaireNudge",
  "paymentInstructions",
  "whatToWear",
  "filmNext",
  "holdLine",
];

// What the highlight film's email says while the project's full film is still
// to come.
export const FILM_NEXT = "I'm still working on your full film, and I'll send it over as soon as it's ready.";

// What those tokens say before the questionnaire's link: `keyed` when the
// link opens the form with the project's details in it, `bare` when it
// doesn't, or opens it short.
export const QUESTIONNAIRE_NUDGE = {
  keyed:
    "When you have a few minutes, there's one thing that helps me prepare, and it's already filled in with what I have:",
  bare: "When you have a few minutes, there's one thing that helps me prepare:",
};
export const QUESTIONNAIRE_LEAD = { keyed: "It's already filled in with what I have:", bare: "Here it is:" };

// Tokens a template puts on a line of their own at the end of a paragraph
// that exists for them, so with no value the whole paragraph is left out:
// the review ask in the gallery's and the full film's email, which only a
// project's one delivery carries, and on a booking only the review session's
// (deliveryAsksReview in delivery-tokens.ts), the link to a proposal, which a
// project may never have, the link to the service's packages, which a service
// hidden from the site has no page for, the add-ons, which most don't have,
// a booking's list of payments still to come and of the sessions it
// reserves, which a one-off never has, and the kickoff's ask for the
// questionnaire, once it's back or for a service with no form. An optional
// token above keeps its line alone, since `{{paymentInstructions}}` shares its
// paragraph with the invoice link.
export const OPTIONAL_PARAGRAPH_TOKENS: readonly EmailToken[] = [
  "galleryReviewUrl",
  "filmReviewUrl",
  "proposalUrl",
  "packagesUrl",
  "addOns",
  "paymentSchedule",
  "bookedSessions",
  "questionnaireAsk",
];

// The most a steer for Draft with AI may say: the draft's prompt is sized
// for it (src/app/api/admin/draft-email/route.ts).
export const STEER_MAX = 600;

// A follow-up a template sets when it's sent: so many days out, or so many
// months after the event date. `note` says what the follow-up is for, and
// `waitsFor` what settles or moves it once it's set (src/lib/follow-up.ts):
// the couple's answer, their signed agreement, their questionnaire, or the
// anniversary email itself. Every template's follow-up names one.
export type FollowUpWait = "reply" | "agreement" | "questionnaire" | "anniversary";
export type TemplateFollowUp = { note: string; waitsFor?: FollowUpWait } & (
  | { days: number }
  | { monthsAfterEvent: number }
);

export type EmailTemplate = {
  id: string;
  name: string;
  // A pipeline stage the template best fits — used to order + group the picker.
  // Values mirror the canonical client statuses in `client-status.ts`.
  stage: string;
  subject: string;
  body: string;
  // What sending it does to the project, applied once the email has gone
  // (see src/lib/email/send-effects.ts):
  // moves the project forward to this status (never back, never out of a
  // closed project);
  advancesTo?: ClientStatus;
  // or closes it with this status, clearing its follow-up and hold;
  closesAs?: ClientStatus;
  // sets the project's next follow-up;
  followUp?: TemplateFollowUp;
  // and holds the date for the service's hold days, unless a hold is running
  // or someone else has the date;
  holdsDate?: boolean;
  // and clears a follow-up the pipeline set at a stage before the one it
  // moves to (one a template for an earlier stage or the call summary set),
  // which it settles; one set by hand, or by a later stage, stays.
  settlesFollowUp?: boolean;
  // or clears the follow-up that planned this very email, on whichever of the
  // booking's sessions holds it.
  settlesAnniversary?: boolean;
  // On a booking with its own contract or retainer, it also moves the other
  // sessions that read them and are still at Booked, and settles their
  // follow-ups (welcomeMoves in src/lib/bookings.ts);
  confirmsBooking?: boolean;
  // or moves this one session on from Booked, and settles its follow-up, once
  // the booking's own contract and retainer cover it (bookingPaper's
  // `covered`), and otherwise nothing.
  confirmsCovered?: boolean;
  // For a booking's sessions alone (src/lib/bookings.ts): Compose lists it
  // only on one, and the send and Already sent refuse it on a one-off.
  bookingOnly?: boolean;
  // The words a renamed template used before. The activity log keeps a
  // template's name, an older email its subject and a project its follow-up
  // note, so each stored one still reads as this template's (sentTemplates
  // in src/lib/next-step.ts, planSendEffects in send-effects.ts).
  formerly?: { name?: string; subject?: string; note?: string };
};

// The full set, ordered along the communication pipeline (new inquiry →
// wrap-up + re-engagement). The compose picker groups consecutive same-stage
// templates, so order here drives the picker's layout.
export const EMAIL_TEMPLATES: EmailTemplate[] = [
  {
    id: "inquiry-reply",
    name: "Inquiry reply",
    stage: "new-inquiry",
    subject: "Your {{serviceNoun}} inquiry",
    body: `Hi {{firstName}},

Thanks so much for reaching out, and for all the details about your {{serviceNoun}}! [A line or two answering something specific they shared.]

[Whether the date is free, and a package that would suit them.]

If you'd like a look at pricing before we talk:
{{packagesUrl}}

The easiest next step is a quick 15-20 minute call, so I can hear what you have in mind and answer any questions. You can grab a time at the link below:
{{discoveryCallUrl}}

If it feels like a good fit, I'll send over the agreement and invoice to lock in your date, and we'll plan the rest together from there.

{{questionnaireNudge}}

Talk soon,
Julian`,
    advancesTo: "responded",
    followUp: { days: 3, note: "Follow up on the inquiry reply", waitsFor: "reply" },
  },
  {
    id: "not-available",
    name: "Not available (offer alternatives)",
    stage: "new-inquiry",
    subject: "About your {{serviceNoun}} date",
    body: `Hi {{firstName}},

Thanks so much for thinking of me for your {{serviceNoun}}! Unfortunately I'm already booked on {{eventDate}}, so I won't be able to photograph it.

[Optional: I'm happy to recommend a couple of photographers I trust for your date. Just say so and I'll send their details.]

If your plans change, feel free to reach out again. I'd love to work with you another time!

Thanks,
Julian`,
    closesAs: "archived",
  },
  {
    id: "discovery-invite",
    name: "Discovery-call invite",
    stage: "responded",
    subject: "A quick call about your {{serviceNoun}}",
    body: `Hi {{firstName}},

Just wanted to follow up on my last email, since I'd love to hear more about your {{serviceNoun}}. A quick 15-20 minute call is the easiest way for me to answer your questions.

You can pick any time that works here:
{{discoveryCallUrl}}

If none of the times there work, just reply with a couple that suit you and I'll make it work.

{{questionnaireNudge}}

Hope to chat soon!

Thanks,
Julian`,
    advancesTo: "responded",
    followUp: { days: 3, note: "Follow up on the call invite", waitsFor: "reply" },
  },
  {
    id: "discovery-recap",
    name: "Recap and quote (after the call)",
    stage: "in-conversation",
    subject: "So good talking, {{firstName}}: your {{eventDate}} {{serviceNoun}}",
    body: `Hi {{firstName}},

It was so great talking today, and thanks so much for walking me through your plans for your {{serviceNoun}} on {{eventDate}} at {{venue}}. [One line calling back to something they said on the call.]

From everything you shared, [2 or 3 of their priorities], I think we'd be a great fit, and I'd love to photograph it!

Based on our conversation, I'd recommend {{packageName}} ({{packagePrice}}):
{{packageInclusions}}

With these added:
{{addOns}}

Here's everything in full:
{{proposalUrl}}

And to see how I'd tell your story, have a look here:
{{sampleGalleryUrl}}

To book, I'll need a signed agreement and a {{retainer}}. {{dateLine}}

Take your time, and feel free to reply anytime with questions. I'm always happy to talk again too:
{{discoveryCallUrl}}

{{questionnaireNudge}}

Looking forward to hopefully being part of your day!

Thanks,
Julian`,
    advancesTo: "proposal-sent",
    holdsDate: true,
    followUp: { days: 6, note: "Follow up on the quote", waitsFor: "reply" },
    formerly: { name: "Recap and proposal (after the call)", note: "Follow up on the proposal" },
  },
  {
    id: "proposal",
    name: "Quote (no call)",
    stage: "proposal-sent",
    subject: "Your quote for {{projectName}}",
    body: `Hi {{firstName}},

As promised, here are the details for {{projectName}} on {{eventDate}}.

For what you described, I'd recommend {{packageName}} ({{packagePrice}}):
{{packageInclusions}}

With these added:
{{addOns}}

Here's everything in full:
{{proposalUrl}}

To help you picture the day, have a look here too:
{{sampleGalleryUrl}}

To book, I'll need a signed agreement and a {{retainer}}. {{dateLine}}

If you have any questions, feel free to reply here or grab a time to talk:
{{discoveryCallUrl}}

{{questionnaireNudge}}

Let me know what you think!

Thanks,
Julian`,
    advancesTo: "proposal-sent",
    holdsDate: true,
    followUp: { days: 6, note: "Follow up on the quote", waitsFor: "reply" },
    formerly: {
      name: "Proposal (no call)",
      subject: "Your proposal for {{projectName}}",
      note: "Follow up on the proposal",
    },
  },
  {
    id: "proposal-follow-up",
    name: "Quote follow-up",
    stage: "proposal-sent",
    subject: "Following up on your quote",
    body: `Hi {{firstName}},

Hope you've been well! No rush at all, just wanted to float my last email about {{projectName}} back to the top of your inbox in case it got buried, and see if any questions have come up.

Here it is again:
{{proposalUrl}}

{{holdLine}}

If it would help to talk through collections, coverage or the timeline, I'd be happy to find a time:
{{discoveryCallUrl}}

{{questionnaireNudge}}

Thanks,
Julian`,
    followUp: { days: 7, note: "Last check-in on the quote", waitsFor: "reply" },
    formerly: {
      name: "Proposal follow-up",
      subject: "Following up on your proposal",
      note: "Last check-in on the proposal",
    },
  },
  {
    id: "contract-deposit",
    name: "Contract & retainer",
    stage: "booked",
    subject: "Two steps to reserve {{eventDate}}",
    body: `Hi {{firstName}},

That's so great to hear, I'm really excited to work with you!! Two quick things to lock in your date:

Sign here: {{contractUrl}}
Pay the {{retainer}}: {{invoiceUrl}}
{{paymentInstructions}}

Give the agreement a read before you sign, and if anything isn't clear, just ask.

Once both are in, the date is yours and we can start planning. You'll find everything in one place as we go:
{{portalUrl}}

After the retainer, that leaves:
{{paymentSchedule}}

{{questionnaireNudge}}

If anything comes up, just let me know!

Thanks,
Julian`,
    advancesTo: "booked",
    followUp: { days: 3, note: "Check the agreement and retainer came in", waitsFor: "agreement" },
  },
  {
    id: "payment-reminder",
    name: "Payment reminder",
    stage: "booked",
    subject: "Payment due {{invoiceDueDate}} for {{paymentFor}}",
    body: `Hi {{firstName}},

Hope you've been well! Just a quick reminder that your {{paymentName}} for {{paymentFor}} is due on {{invoiceDueDate}}.

You can pay here:
{{invoiceUrl}}
{{paymentInstructions}}

If you have any questions about the invoice, let me know.

{{questionnaireNudge}}

I appreciate it!

Thanks,
Julian`,
  },
  {
    id: "booking-welcome",
    name: "Booking welcome",
    stage: "contract-signed",
    subject: "You're booked for {{eventDate}}",
    body: `Hi {{firstName}},

It's official, I'm {{makingProject}} {{projectName}}!! Thanks so much for choosing me, and for getting the agreement and retainer back to me.

You're booked for:
{{bookedSessions}}

I keep everything in one place for you: your status, dates, links and files, and a way to write to me. Here it is:
{{portalUrl}}

Still to pay:
{{paymentSchedule}}

{{questionnaireNudge}}

I'll be in touch closer to the time so we can plan everything together. Until then, feel free to reply anytime with questions. Looking forward to working with you!

Thanks,
Julian`,
    advancesTo: "contract-signed",
    settlesFollowUp: true,
    confirmsBooking: true,
  },
  {
    // A session added to a booking after its booking welcome went out: the
    // short welcome to that session, which moves it on when the booking
    // already covers it.
    id: "next-session",
    name: "Your next session",
    stage: "contract-signed",
    subject: "Your {{serviceNoun}} is on the calendar",
    body: `Hi {{firstName}},

Your {{serviceNoun}} on {{eventDate}} is locked in on my calendar, as part of your booking with me. I'm really looking forward to it!

{{questionnaireNudge}}

Everything for your booking is in one place, this session included:
{{portalUrl}}

Feel free to reply anytime with questions.

Thanks,
Julian`,
    confirmsCovered: true,
    bookingOnly: true,
  },
  {
    id: "planning-kickoff",
    name: "Planning kickoff",
    stage: "planning",
    subject: "Planning your {{serviceNoun}}",
    body: `Hi {{firstName}},

Hope you've been well! Your {{serviceNoun}} is getting close, so it's time to plan.

When you have a few minutes, could you fill out a form for me? It covers your timeline, the shots you care about most, the key people, and any details you want me to catch.
{{questionnaireAsk}}

You can grab a time to plan the day together here:
{{planningCallUrl}}

And for everything else:
{{portalUrl}}

Let me know if you have any questions!

Thanks,
Julian`,
    advancesTo: "planning",
    followUp: { days: 7, note: "Check the questionnaire came back", waitsFor: "questionnaire" },
  },
  {
    id: "questionnaire-reminder",
    name: "Questionnaire reminder",
    stage: "planning",
    subject: "Your planning questionnaire",
    body: `Hi {{firstName}},

When you have a few minutes, finishing the form helps me arrive prepared for your {{serviceNoun}}.
{{questionnaireLead}} {{questionnaireUrl}}

It's completely fine if you don't have every detail yet. Just answer what you can for now, and we'll fill in the rest together.

Once it's in, we can plan the day together:
{{planningCallUrl}}

Thanks so much!

Julian`,
    followUp: { days: 5, note: "Check the questionnaire came back", waitsFor: "questionnaire" },
  },
  {
    id: "timeline-details",
    name: "Timeline & final details",
    stage: "scheduled",
    subject: "Your photography timeline for {{eventDate}}",
    body: `Hi {{firstName}},

Here's the plan for {{eventDate}}, based on everything we've talked through:
{{timelineUrl}}

Let me know if anything looks off. A few things I still need to confirm:
[detail]
[detail]

Once it's all set, go ahead and share it with your other vendors so everyone's working from the same plan. If it's easier to go through it together, you can book a time here:
{{planningCallUrl}}

{{questionnaireNudge}}

Looking forward to the day!

Thanks,
Julian`,
    advancesTo: "scheduled",
  },
  {
    id: "session-prep",
    name: "Session prep (what to wear, where to meet)",
    stage: "scheduled",
    subject: "Getting ready for {{eventDate}}",
    body: `Hi {{firstName}},

I'm really looking forward to your {{serviceNoun}} on {{eventDate}}! A few things to help you get ready:

Where to meet: [the spot, how to find it and when to be there]
{{whatToWear}}
What to bring: [layers, props or anything that means something to you]
How it'll go: [how long we have, and what we'll start with]

If you'd rather talk it through:
{{planningCallUrl}}

Afterwards, your gallery will be ready within [how long].

{{questionnaireNudge}}

See you soon!

Thanks,
Julian`,
  },
  {
    // The plan for a surprise proposal, to the one asking and nobody else
    // (CLIENT_ALONE in src/lib/client-alone.ts). Its subject gives
    // nothing away on a phone someone else can see.
    id: "surprise-plan",
    name: "Surprise proposal plan",
    stage: "scheduled",
    subject: "Details for {{eventDate}}",
    body: `Hi {{firstName}},

I'm really excited for you!! Here's the plan for {{eventDate}}, so all you have to think about is the question:

Where to stand: [the exact spot, how to recognize it and which way you each face]
Your cue: [what tells you it's time]
Where I'll be: [where I'll wait, out of sight]
If it rains: [plan]

I'll get there early. If you can, share your location with me from your phone that day, so I can see you're on the way. I won't call or text while you're together unless you write first, so nothing gives it away.

After you ask, take all the time you want. I'll come over once you've had a moment, introduce myself, and we'll take some portraits of the two of you.

Your gallery will be ready within [how long].

If you'd like to go over all of it once more before the day:
{{planningCallUrl}}

Thanks,
Julian`,
  },
  {
    id: "week-of",
    name: "Week-of / final details",
    stage: "scheduled",
    subject: "Final details for {{eventDate}}",
    body: `Hi {{firstName}},

Your day is almost here!! A few final notes:

Start time and where to meet: [details]
What to bring: [details]
Weather backup: [plan]
Anything else to know: [details]

If anything has changed, just reply and let me know. Otherwise, enjoy the day and leave the {{deliverables}} to me.

{{questionnaireNudge}}

See you soon!

Thanks,
Julian`,
    advancesTo: "scheduled",
  },
  {
    id: "post-shoot-thank-you",
    name: "Post-shoot thank-you",
    stage: "shot",
    subject: "Thank you, {{firstName}}",
    body: `Hi {{firstName}},

Thanks so much for having me! [A specific favorite moment from the day.]

I'm editing your {{deliverables}} now, and you can expect [a sneak peek within X days / everything in X weeks]. I'll keep you posted, and everything will arrive here:
{{portalUrl}}

Looking forward to sharing it all with you!

Thanks,
Julian`,
    advancesTo: "editing",
  },
  {
    id: "sneak-peek",
    name: "Sneak peek",
    stage: "editing",
    subject: "A first look at your {{serviceNoun}}",
    body: `Hi {{firstName}},

Here's a first look at your {{serviceNoun}} while I finish editing the rest:
{{highlightsUrl}}

The rest is on its way. [Optional: feel free to share these, and tag me if you post them.]

Hope you love them!

Thanks,
Julian`,
    advancesTo: "editing",
    formerly: { subject: "A first look at your {{serviceNoun}} photos" },
  },
  {
    id: "highlight-film",
    name: "Highlight film",
    stage: "editing",
    subject: "Your highlight film is ready",
    body: `Hi {{firstName}},

I'm excited to share this one with you!! Your highlight film is finished, and I had a great time putting it together. [A favorite moment from the day, or a part of the edit you love.]

Find a comfy spot, turn the sound up, and watch it here:
{{highlightFilmUrl}}

You'll also want your own copy. You can download the original video file here until [last day of the WeTransfer link]:
[WeTransfer link]

{{filmNext}}

Let me know what you think!

Thanks,
Julian`,
    advancesTo: "editing",
  },
  {
    id: "gallery-delivery",
    name: "Gallery delivery",
    stage: "delivered",
    subject: "Your {{projectName}} gallery is ready",
    body: `Hi {{firstName}},

Your {{projectName}} gallery is ready!! You can view, download and share your photos here:
{{galleryUrl}}

[A favorite moment or two from the day.] I'd save a copy in at least two places, so they're always safe.

If you'd like prints or an album, just reply and I'd be happy to help.

And if you have a minute to spare, a few words from you really make a difference to a small business like mine:
{{galleryReviewUrl}}

Hope you love them!

Thanks,
Julian`,
    advancesTo: "delivered",
  },
  {
    id: "film-delivery",
    name: "Full film",
    stage: "delivered",
    subject: "Your full film is ready",
    body: `Hi {{firstName}},

I've been looking forward to sending you this one!! Your full film is finished, so now you can relive the whole thing and not just the highlights. [What's in it: the ceremony from start to finish, the speeches, the first dance.]

[A favorite moment or two from the film.] Whenever you have some time to sit down together, you can watch it here:
{{filmUrl}}

The original video file is yours to keep too. You can download it here until [last day of the WeTransfer link]:
[WeTransfer link]

I'd save a copy in at least two places, so it's always safe.

And if you have a minute to spare, a few words from you really make a difference to a small business like mine:
{{filmReviewUrl}}

Thanks again for letting me be part of it, and I hope you love it!

Thanks,
Julian`,
    advancesTo: "delivered",
  },
  {
    id: "prints-albums",
    name: "Prints & albums",
    stage: "delivered",
    subject: "Prints and albums from your gallery",
    body: `Hi {{firstName}},

If you'd like some of your photos on paper, I'd love to help with prints, wall art or an album.

[A line about your album and print options, with starting prices.]

You can order fine-art prints right here:
{{galleryUrl}}

For a custom album, just reply and I'll walk you through it!

Thanks,
Julian`,
  },
  {
    id: "review-request",
    name: "Review request",
    stage: "complete",
    subject: "Would you leave a review?",
    body: `Hi {{firstName}},

I really enjoyed {{making}} your {{serviceNoun}}, and thanks again for trusting me with it!

If you have a couple of minutes, would you mind writing a few words about working together? Most of my clients find me through people like you, and a review helps them decide. Here's the link:
{{reviewUrl}}

No pressure either way!

Thanks,
Julian`,
    advancesTo: "complete",
    followUp: { monthsAfterEvent: 11, note: "Anniversary email", waitsFor: "anniversary" },
  },
  {
    id: "referral-ask",
    name: "Referral ask",
    stage: "complete",
    subject: "Know someone with a date coming up?",
    body: `Hi {{firstName}},

Hope you're well! I really enjoyed working with you on {{projectName}}. If a friend or family member has something coming up, I'd be so grateful if you passed my name along. Most of my work comes from past clients.

[Optional: as a thank-you, I can offer you and them (incentive).]

Thanks so much either way!

Best,
Julian`,
  },
  {
    id: "anniversary",
    name: "Anniversary / re-engagement",
    stage: "complete",
    subject: "Happy anniversary, {{firstName}}",
    body: `Hi {{firstName}},

Happy anniversary! I was thinking back to {{projectName}}: [a memory from the day]. Hope the year has been good to you.

If you'd like new portraits, an anniversary session or family photos, I'd love to photograph you again. You can get started at the link below whenever you're ready:
{{inquireUrl}}

Best,
Julian`,
    settlesAnniversary: true,
  },
  {
    id: "re-engagement",
    name: "Re-engagement (cooled lead)",
    stage: "lost",
    subject: "Checking in about your {{serviceNoun}}",
    body: `Hi {{firstName}},

Hope you've been well! Just wanted to check in about your {{serviceNoun}}. If you're still looking for a photographer, I'd love to help. And if your plans have changed, no worries at all.

[Optional: a line picking up where we left off.]

If now's a good time, reply here or grab a time:
{{discoveryCallUrl}}

Thanks,
Julian`,
    followUp: { days: 7, note: "Last check-in, then close the lead", waitsFor: "reply" },
  },
  {
    id: "booked-elsewhere",
    name: "Booked elsewhere (graceful goodbye)",
    stage: "declined",
    subject: "Thanks for considering me",
    body: `Hi {{firstName}},

Thanks for letting me know, and for considering me for your {{serviceNoun}}! I hope the day and the lead-up to it go really well.

If anything changes down the road, you're always welcome to reach out. The same goes for photos later on (engagement, family, an anniversary). And if you ever need a recommendation, I'd be happy to point you to someone good.

Take care!

Thanks,
Julian`,
    closesAs: "declined",
  },
];

// Substitute `{{token}}` with a value from the context. A paragraph with a
// line holding only an optional paragraph token with no value is left out
// whole, and a line holding only an optional token with no value is left
// out, with the blank line around it; any other token without a value is
// left as a visible `[token]` so Julian fills it in.
export function fillTemplate(
  text: string,
  ctx: Record<string, string | undefined>,
): string {
  const optional = new Set<string>(OPTIONAL_TOKENS);
  const paragraphs = new Set<string>(OPTIONAL_PARAGRAPH_TOKENS);
  // The token a line holds alone, when it holds one with no value.
  const emptyAlone = (line: string, among: Set<string>) => {
    const only = line.trim().match(/^\{\{(\w+)\}\}$/)?.[1];
    return !!only && among.has(only) && !ctx[only]?.trim();
  };
  const kept = text
    .split(/\n[ \t]*\n/)
    .filter((paragraph) => !paragraph.split("\n").some((line) => emptyAlone(line, paragraphs)))
    .join("\n\n")
    .split("\n")
    .filter((line) => !emptyAlone(line, optional))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
  return kept.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const v = ctx[key];
    return v && v.trim() ? v : `[${key}]`;
  });
}

// Consecutive same-stage templates grouped together, so the compose picker
// reads in pipeline order.
export const GROUPED_TEMPLATES: { stage: string; items: EmailTemplate[] }[] = (() => {
  const groups: { stage: string; items: EmailTemplate[] }[] = [];
  for (const t of EMAIL_TEMPLATES) {
    const last = groups[groups.length - 1];
    if (last && last.stage === t.stage) last.items.push(t);
    else groups.push({ stage: t.stage, items: [t] });
  }
  return groups;
})();
