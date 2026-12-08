// Transactional notification senders (server-only). Each renders the shared
// branded layout and sends through sendEmail(), which throws when an email
// doesn't go out; callers decide whether that fails their request. Beside
// Julian's own alerts and the second photographer's invite: the note to the
// client when a partner or a Cc address is saved on their project (on the
// thread, to the client alone), and the partner's portal invite (from the
// alerts sender, to the partner alone, never on the thread).

import { render } from "@react-email/components";
import {
  BrandedEmailLayout,
  NotificationEmailTemplate,
  type NotificationItem,
} from "./email-templates";
import { sendEmail, type SendResult } from "./send";
import type { OwnerSettings } from "./email-helpers";
import { PARTNER_INVITE_SUBJECT } from "./inbound";
import { clientFirst } from "./thread-mail";
import { getSiteSettings } from "@/lib/content";
import { clientProjectLabel } from "@/lib/project-name";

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
    `I've shared the project "${opts.projectName}" with you for second-photographer access.`,
    "Sign in to see the shoot details, key dates, documents and the client's planning notes: everything you need to show up prepared. The button below signs you straight in.",
  ];
  const expiry = `This sign-in link expires in 20 minutes. For a fresh one, sign in at ${signIn}.`;
  const html = await render(
    BrandedEmailLayout({
      preview: `${settings.siteName} shared a project with you`,
      children: NotificationEmailTemplate({
        heading: "You've been added to a shoot",
        lines: [...lines, expiry],
        cta: { label: "Open the project →", href: opts.inviteLink },
      }),
    }),
  );
  await sendEmail({
    replyTo: settings.contactEmail,
    to: opts.to,
    subject: `${settings.siteName} shared "${opts.projectName}" with you`,
    html,
    text: `${lines.join("\n\n")}\n\nOpen the project: ${opts.inviteLink}\n\n${expiry}`,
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
    `Hi, you're now on my client portal for ${label}, with ${first}.`,
    "Sign in to see the plans, our messages, invoices and the questionnaire. The button below signs you straight in.",
  ];
  const expiry = `This sign-in link expires in 20 minutes. For a fresh one, sign in at ${signIn} with this address.`;
  const html = await render(
    BrandedEmailLayout({
      preview: subject,
      children: NotificationEmailTemplate({
        heading: subject,
        lines: [...lines, expiry],
        cta: { label: "Open the project →", href: invite.inviteLink },
      }),
    }),
  );
  await sendEmail({
    replyTo: invite.replyTo,
    to: invite.to,
    subject,
    html,
    text: `${lines.join("\n\n")}\n\nOpen the project: ${invite.inviteLink}\n\n${expiry}`,
    idempotencyKey: `partner-invite-${invite.key}`,
  });
}
