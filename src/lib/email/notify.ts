// Transactional notification senders (server-only). Each renders the shared
// branded layout and sends through sendEmail(), which throws when an email
// doesn't go out; callers decide whether that fails their request. Beside
// Julian's own alerts and the second photographer's invite: the note to the
// client when a partner or a Cc address is saved on their project (on the
// thread, to the client alone), and the partner's portal invite (from the
// alerts sender, to the partner alone, never on the thread). Also where an
// answer to a form's alert goes, the footer that says so, what a form's alert
// says about a submit that came without the project's link, and who else is on
// the date a submit gave.

import { render } from "@react-email/components";
import * as Sentry from "@sentry/nextjs";
import {
  BrandedEmailLayout,
  NotificationEmailTemplate,
  type EmailLinePart,
  type NotificationItem,
} from "./email-templates";
import { projectReplyAddress, sendEmail, type SendResult } from "./send";
import type { OwnerSettings } from "./email-helpers";
import { ALERT_FRAGMENTS, PARTNER_INVITE_SUBJECT } from "./inbound";
import { answerReachesLine, clientFirst, type ThreadPeople } from "./thread-mail";
import { getSiteSettings } from "@/lib/content";
import { getThreadProject } from "@/lib/messages";
import { mailPeople } from "@/lib/bookings-store";
import { thisDateLine } from "@/lib/date-check";
import { readDateCheck } from "@/lib/date-check-store";
import { listOf } from "@/lib/field-format";
import { clientProjectLabel } from "@/lib/project-name";
import { LINK_WORDS } from "@/lib/labels";
import { settleWithin } from "@/lib/settle-within";

// Where the owner's alerts go: INQUIRY_TO, else the studio address in Sanity.
// Every address of his own is ownerAddresses (email-helpers.ts).
export function ownerAddress(settings: OwnerSettings): string {
  return process.env.INQUIRY_TO || settings.contactEmail;
}

// An email to Julian in the branded notification layout. The text part reads
// the same: the heading, the lines, each item with its link, then the button's
// link. Throws when the email doesn't go out.
export async function emailOwner(email: {
  subject: string;
  // The inbox preview line; the heading when not given.
  preview?: string;
  heading: string;
  lines: string[];
  items?: NotificationItem[];
  cta: { label: string; href: string };
  idempotencyKey?: string;
}): Promise<void> {
  const settings = await getSiteSettings();
  const html = await render(
    BrandedEmailLayout({
      preview: email.preview ?? email.heading,
      children: NotificationEmailTemplate({
        heading: email.heading,
        lines: email.lines,
        items: email.items,
        cta: email.cta,
      }),
    }),
  );
  const text = [
    email.heading,
    ...email.lines,
    ...(email.items ?? []).map((i) => `${i.title}\n${i.text}\n${i.link.label}: ${i.link.href}`),
    // The button's arrow stays in the HTML.
    `${email.cta.label.replace(/\s*→$/, "")}: ${email.cta.href}`,
  ].join("\n\n");
  await sendEmail({
    sender: "site",
    to: ownerAddress(settings),
    subject: email.subject,
    html,
    text,
    ...(email.idempotencyKey ? { idempotencyKey: email.idempotencyKey } : {}),
  });
}

// Where Julian's answer to a form's alert (a new inquiry, a questionnaire)
// goes, and who it reaches:
//   - "thread": a project holds the submission and has a reply address
//     (projectReplyAddress), so the answer goes to reply+ and the relay sends
//     it on to the project's people;
//   - "client": a project holds it, but there is no reply address, so the
//     answer goes straight to the client;
//   - "none": no project holds it (the store failed or isn't set up), so the
//     answer goes straight to the client.
// `people` are who an answer on reply+ reaches, else the client alone.
export type FormAlertReply = {
  // The alert's Reply-To.
  replyTo: string;
  via: "thread" | "client" | "none";
  people: Pick<ThreadPeople, "client" | "partner" | "cc">;
};

// Reads a form alert's reply address and the people an answer may reach
// (mailPeople, so not the partner of a surprise) together, so a route can
// start it right after its record write and let it overlap other waits. A
// people read that throws is reported at warning, under `route`, and leaves
// the client alone named; the reply address it found is kept. Never throws.
export async function formAlertReply(
  projectId: string | null,
  client: { name?: string; email: string },
  route: string,
): Promise<FormAlertReply> {
  const name = client.name?.trim();
  const alone = { client: name ? { email: client.email, name } : { email: client.email } };
  if (!projectId) return { replyTo: client.email, via: "none", people: alone };
  const [address, people] = await Promise.all([
    projectReplyAddress(projectId, route),
    getThreadProject(projectId)
      .then((project) => (project ? mailPeople(project, route) : alone))
      .catch((err: unknown) => {
        Sentry.captureException(err, { tags: { route, stage: "reply-people" }, level: "warning" });
        return alone;
      }),
  ]);
  return address
    ? { replyTo: address, via: "thread", people }
    : { replyTo: client.email, via: "client", people: alone };
}

// How long a form's alert waits to hear who else is on its date.
const DATE_WAIT_MS = 5_000;

// The line a form's alert carries when someone else is on the date the submit
// gave ("This date: Booked: …", thisDateLine in src/lib/date-check.ts), for a
// route to start beside its other reads. The date is checked as the filed
// project's, so the couple's own other projects and sessions are never it. It
// names other clients, so it's for the owner's alert alone, and only where an
// answer to that alert goes through the site, which stops one that quotes it
// (quotesAlert in ./inbound.ts). Where an answer goes straight to the client
// (`reply`), the line names nobody. Nothing without a project or a date, and
// nothing when the check fails (reported at warning) or takes longer than
// DATE_WAIT_MS: the alert goes all the same. Never throws.
export const DATE_NAMELESS = "Someone else is on this date. Open the project to see who.";
export async function formDateLine(
  projectId: string | null,
  date: string | undefined,
  reply: Promise<FormAlertReply>,
  route: string,
): Promise<string | undefined> {
  if (!projectId || !date?.trim()) return undefined;
  const read = async () => {
    const project = await getThreadProject(projectId);
    const line = project && thisDateLine(await readDateCheck({ ...project, eventDate: date }, route));
    if (!line) return null;
    return (await reply).via === "thread" ? line : DATE_NAMELESS;
  };
  const line = read().catch((err: unknown) => {
    Sentry.captureException(err, { tags: { route, stage: "date-check" }, level: "warning" });
    return null;
  });
  return (await settleWithin(line, DATE_WAIT_MS)) ?? undefined;
}

// What a questionnaire's alert says about answers that came without the
// project's link: `held` opens the alert on answers held for review,
// `bookingHeld` on answers held on a booking's session (always held there,
// answers or not), `filled` on answers that only filled a project that had
// none, and `footer` joins the reply+ footer of a held set, since whoever
// sent it may not be on the project. Answers that are there already, word for
// word, change nothing: `already` opens the alert when they're the project's
// own, with `otherWaiting` after it while other answers are held for review
// there, and `waiting` when they're the ones held. `already` also says it of
// changes sent again through the link or signed in.
export const KEYLESS_ANSWERS = {
  held: "These answers came without the project's link, so they're held. Accept or Discard them on the project. Its current answers are unchanged.",
  bookingHeld:
    "These answers came without the session's link, so they're held. On a booking they're never filled in without it. Accept them onto the right session, or Discard them.",
  filled: "These came without the project's link, so they only filled empty fields and the status didn't move.",
  already: "These answers are already on the project.",
  otherWaiting: "A different set is still waiting for review.",
  waiting: "These answers are already waiting for your review.",
  surprise:
    "They make this a surprise, and their partner is on the project. Accept them before you reply, or your answer reaches them both.",
  footer: "They came without the link, so whoever sent them may not be who a reply reaches.",
} as const;

// What a questionnaire's alert says of answers that joined the ones a project
// had, by the day those came ("June 3") when it's known: `changed` opens the
// list of what changed, and `same` stands in its place when nothing did.
export const CHANGED_ANSWERS = {
  changed: (day?: string) => `Changed since ${day || "they last answered"}:`,
  same: (day?: string) => `Nothing changed since ${day || "they last answered"}.`,
} as const;

// What an inquiry's alert says about a repeat inquiry that came without the
// project's link and is held on its thread for the owner alone: `held` opens
// the alert, and `footer` joins the reply+ footer, since whoever sent it may
// not be on the project.
export const KEYLESS_INQUIRY = {
  held: "This inquiry came without the project's link, so it's held for you only. If it's theirs, confirm it on the project's thread.",
  footer: "It came without the link, so whoever sent it may not be who a reply reaches.",
} as const;

// The other open projects a form's address could have landed on, by their
// labels, as a form's alert names them; none when there are none.
export function alsoOpenLine(others: readonly { label: string }[]): string | undefined {
  return others.length ? `Also open for this address: ${others.map((o) => o.label).join(", ")}` : undefined;
}

// The lines a form's alert ends with, in its HTML and at the end of its text,
// naming only what the alert holds: `assessment` for the inquiry's (whether
// an AI assessment is in it), `files` for the questionnaire's (whether it
// lists uploaded files), and `held` when it's about a submit held for the
// owner (the inquiry's KEYLESS_INQUIRY.footer or the questionnaire's
// KEYLESS_ANSWERS.footer, on reply+ only: replying anywhere else goes to the
// address that sent it). What an answer straight to the client would quote to
// them is named to be taken out first.
export function formAlertFooter(
  reply: FormAlertReply,
  holds: ({ assessment: boolean } | { files: boolean }) & { held?: boolean },
): string[] {
  if (reply.via === "thread") {
    return [
      answerReachesLine(reply.people),
      `${ALERT_FRAGMENTS.copyOnProject} Gmail's Cc or Bcc would send them this whole email.`,
      ...(holds.held ? ["assessment" in holds ? KEYLESS_INQUIRY.footer : KEYLESS_ANSWERS.footer] : []),
    ];
  }
  const name = clientFirst(reply.people.client);
  if (reply.via === "client") {
    const out = listOf([
      ...("assessment" in holds && holds.assessment ? ["the assessment"] : []),
      "files" in holds && holds.files ? "the project and file links" : "the project links",
    ]);
    return [`Replying goes straight to ${name} with this email quoted.`, `Take ${out} out of the quote first.`];
  }
  if (!("assessment" in holds)) return [`These answers aren't on a project, so replying goes straight to ${name}.`];
  return [
    `This inquiry isn't on a project, so replying goes straight to ${name} with this email quoted.`,
    ...(holds.assessment ? ["Take the assessment out of the quote first."] : []),
  ];
}

// Whether Julian is emailed about what clients do in the portal (edit their
// details, start a project, upload a file). Defaults on; set
// NOTIFY_CLIENT_EDITS=false to mute them.
export function portalNotifyEnabled(): boolean {
  return process.env.NOTIFY_CLIENT_EDITS !== "false";
}

// Tell Julian what a client did in the portal, with a link to the project.
// Throws when the email doesn't go out; callers report it at warning, since
// what the client did has already been saved.
export async function notifyOwnerOfPortal(opts: {
  subject: string;
  heading: string;
  lines: string[];
  cta: { label: string; href: string };
}): Promise<void> {
  if (!portalNotifyEnabled()) return;
  await emailOwner(opts);
}

// The invites' plain text has no button, so a line pointing at it points at
// the link that stands in for it.
const textLine = (line: string) => line.replace("The button below", "The link below");

// The invites' line about the sign-in link running out: in the HTML, the
// portal's sign-in page as a named link ("sign in here"); in the text, its
// address ("sign in at <url>"). `after` is what follows the link.
function expiryLines(signIn: string, after = ""): { html: EmailLinePart[]; text: string } {
  const lead = "This sign-in link expires in 20 minutes. For a fresh one, ";
  return {
    html: [lead, { text: LINK_WORDS["sign-in"], href: signIn }, `${after}.`],
    text: `${lead}sign in at ${signIn}${after}.`,
  };
}

// Invite a second photographer to a project they've been granted read access to.
// `inviteLink` is a one-click portal sign-in link minted by the caller (which
// has the request origin).
export async function sendCollaboratorInviteEmail(opts: {
  to: string;
  projectName: string;
  inviteLink: string;
}): Promise<void> {
  const settings = await getSiteSettings();
  const signIn = `${new URL(opts.inviteLink).origin}/portal`;
  const lines = [
    "Hi,",
    `I've shared the project "${opts.projectName}" with you for second-photographer access.`,
    "Once you sign in, you'll see the shoot details, key dates, documents and the client's planning notes, so you have everything you need to show up prepared. The button below signs you straight in.",
  ];
  const expiry = expiryLines(signIn);
  const closing = ["Looking forward to shooting with you! If you have any questions, just let me know.", "Julian"];
  const html = await render(
    BrandedEmailLayout({
      preview: "I've shared a project with you",
      children: NotificationEmailTemplate({
        heading: "You've been added to a shoot",
        lines: [...lines, expiry.html, ...closing],
        cta: { label: "Open the project →", href: opts.inviteLink },
      }),
    }),
  );
  await sendEmail({
    replyTo: settings.contactEmail,
    to: opts.to,
    subject: `I've shared "${opts.projectName}" with you`,
    html,
    text: [...lines.map(textLine), `Open the project: ${opts.inviteLink}`, expiry.text, ...closing].join("\n\n"),
  });
}

// What the people notice and the partner's invite read of a project: the
// client's address and name (for their first name), and what names the
// project to the couple (clientProjectLabel). Never the partner's name, which
// a form can write.
export type PeopleMailProject = {
  id: string;
  email?: string | null;
  clientName?: string | null;
  projectName?: string | null;
  serviceType?: string | null;
};

// Tell the client that Julian saved a partner (`role` "partner") or added an
// address to the Cc list ("cc") on their project. It goes to the client's
// saved address alone (no Cc, no Bcc, never the new address), from Julian on
// the project's thread as a project update, under its own subject, keyed
// people-<key> so a retry never sends it twice. It names the address only.
// Throws when it doesn't go out.
export async function sendPeopleNotice(notice: {
  project: PeopleMailProject;
  role: "partner" | "cc";
  address: string;
  key: string;
}): Promise<SendResult> {
  const { project, address } = notice;
  const to = project.email?.trim();
  if (!to) throw new Error("The project has no client email.");
  const first = clientFirst({ email: to, name: project.clientName ?? undefined });
  const label = clientProjectLabel(project);
  const subject =
    notice.role === "partner" ? `I added ${address} to ${label}` : `I'm copying ${address} on emails about ${label}`;
  const lines =
    notice.role === "partner"
      ? [
          `Hi ${first}, I added ${address} to ${label} as your partner.`,
          "From now on my emails about it go to you both. They can write to me on this thread, and they can sign in to your client portal with that address, where they'll see the whole project, our earlier messages included.",
          "If you didn't ask for this, reply to this email and I'll take them off.",
        ]
      : [
          `Hi ${first}, from now on I'll copy ${address} on my emails about ${label}.`,
          "They'll see those emails and their links, and they can reply. They can't sign in to your client portal, and the questionnaire link they get doesn't show your details.",
          "If you didn't ask for this, reply to this email and I'll stop.",
        ];
  const html = await render(
    BrandedEmailLayout({
      preview: subject,
      children: NotificationEmailTemplate({ heading: subject, lines }),
    }),
  );
  return sendEmail({
    to,
    subject,
    html,
    text: lines.join("\n\n"),
    idempotencyKey: `people-${notice.key}`,
    thread: { projectId: project.id, kind: "update", subject: "own" },
  });
}

// Invite the partner saved on a project to its client portal. `inviteLink`
// is a one-click sign-in link the caller minted for the stored partner
// address (it has the request origin); `replyTo` is the project's reply
// address, so an answer lands on the thread as the partner's. It goes to the
// partner alone, from the alerts sender, with no thread row: a copy that
// comes back is dropped as the site's own mail, and its live link is never
// relayed. Keyed partner-invite-<key>. Throws when it doesn't go out.
export async function sendPartnerInviteEmail(invite: {
  to: string;
  project: PeopleMailProject;
  inviteLink: string;
  replyTo: string;
  key: string;
}): Promise<void> {
  const label = clientProjectLabel(invite.project);
  const first = clientFirst({ email: invite.project.email ?? "", name: invite.project.clientName ?? undefined });
  const signIn = `${new URL(invite.inviteLink).origin}/portal`;
  const subject = `${PARTNER_INVITE_SUBJECT}${label}`;
  const lines = [
    "Hi,",
    `I've added you to my client portal for ${label}, along with ${first}.`,
    "Once you sign in, you'll see the plans, our messages, invoices and the questionnaire. The button below signs you straight in.",
  ];
  const expiry = expiryLines(signIn, " with this address");
  const closing = ["Looking forward to working with you both! If you have any questions, just reply to this email.", "Julian"];
  const html = await render(
    BrandedEmailLayout({
      preview: subject,
      children: NotificationEmailTemplate({
        heading: subject,
        lines: [...lines, expiry.html, ...closing],
        cta: { label: "Open the project →", href: invite.inviteLink },
      }),
    }),
  );
  await sendEmail({
    replyTo: invite.replyTo,
    to: invite.to,
    subject,
    html,
    text: [...lines.map(textLine), `Open the project: ${invite.inviteLink}`, expiry.text, ...closing].join("\n\n"),
    idempotencyKey: `partner-invite-${invite.key}`,
  });
}
