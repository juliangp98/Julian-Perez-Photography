// Who sees which message on a project's thread, who it's from, what counts as
// the conversation, and which held messages the owner can act on. The client
// sees what passed between them and Julian: their own portal posts, inquiries
// and mail from their own address, and what Julian sent them. Mail Julian
// files from others (a venue, a second photographer) stays his alone, and only
// the client's own writing counts as them writing. Pure, so the views, the
// last-contact rules, the thread mail and the specs share it.

import { addressOf } from "./email/inbound";
import type { ThreadPeople } from "./email/thread-mail";
import type { ClientMessage, MessageKind, MessageStatus } from "./messages";

// What the client may see of their own thread: nothing held back for review.
export const CLIENT_VISIBLE: MessageStatus[] = ["sent", "delivered", "delayed", "received"];

type Sender = Pick<ClientMessage, "direction" | "channel" | "kind" | "fromAddr">;

// The addresses in a To or Cc value ("Avery <a@x.com>, b@y.com").
export function addressesIn(value?: string): string[] {
  return (value?.match(/[^\s<>,;"]+@[^\s<>,;"]+/g) ?? []).map((a) => addressOf(a));
}

// Whether an incoming message is the client's own: a portal post, an inquiry,
// or mail from the address on the project.
export function fromClient(m: Sender, clientEmail?: string): boolean {
  if (m.direction !== "in") return false;
  if (m.channel === "portal" || m.kind === "inquiry") return true;
  return !!clientEmail && !!m.fromAddr && addressOf(m.fromAddr) === addressOf(clientEmail);
}

// Whether the client sees a message in their portal. Mail Julian filed from
// Gmail shows only when it was to them, in To or Cc; an old filed message
// with no recipient recorded stays hidden rather than guessed.
export function visibleToClient(
  m: Sender & Pick<ClientMessage, "status" | "toAddr" | "ccAddr">,
  clientEmail?: string,
): boolean {
  if (!CLIENT_VISIBLE.includes(m.status)) return false;
  if (m.direction === "in") return fromClient(m, clientEmail);
  if (m.kind !== "imported") return true;
  return !!clientEmail && [...addressesIn(m.toAddr), ...addressesIn(m.ccAddr)].includes(addressOf(clientEmail));
}

// Whether a message is mail from the client's own address that Resend
// couldn't verify, held until the owner checks it's theirs: a reply, or mail
// to julian@. The Today list's held-reply row, the project's next step and
// the drafter read it. Matches last_held_at in the client_last_contact view.
export function heldFromClient(
  m: Pick<ClientMessage, "direction" | "status" | "kind" | "fromAddr">,
  clientEmail?: string,
): boolean {
  if (m.direction !== "in" || m.status !== "unverified") return false;
  if (m.kind !== "reply" && m.kind !== "direct") return false;
  return !!clientEmail && !!m.fromAddr && addressOf(m.fromAddr) === addressOf(clientEmail);
}

// Whether a message is part of the conversation with the client: the
// client's own writing that was received (a reply from their address, a portal
// post, a repeat inquiry; see fromClient), or something Julian wrote that went
// out, by email or in the portal. Leaves out mail from anyone else on the
// thread, bounces, out-of-office replies held back, relays never sent, and the
// site's automatic emails. Matches the client_last_contact view.
export const WRITTEN_KINDS: MessageKind[] = ["compose", "relay", "imported", "portal"];
export const WENT_OUT: MessageStatus[] = ["sent", "delivered", "delayed"];
export function wentOutWritten(m: Pick<ClientMessage, "direction" | "kind" | "status">): boolean {
  return m.direction === "out" && WRITTEN_KINDS.includes(m.kind) && WENT_OUT.includes(m.status);
}
export function isConversation(
  m: Pick<ClientMessage, "direction" | "channel" | "kind" | "status" | "fromAddr">,
  clientEmail?: string,
): boolean {
  return m.direction === "in" ? m.status === "received" && fromClient(m, clientEmail) : wentOutWritten(m);
}

// How long Resend keeps a received email's files, counted from when it
// arrived.
export const RECEIVED_FILES_DAYS = 30;

// Whether the owner can release a held reply of his to the client (the
// Release button and the release route share it): his reply from Gmail, held
// (out, `unverified`, kind relay), on the given project when one is named,
// and, when it carries files, received within the days Resend keeps them.
export function canRelease(
  m: Pick<ClientMessage, "direction" | "status" | "kind" | "projectId" | "attachments" | "sentAt">,
  now: Date | number,
  projectId?: string,
): boolean {
  if (m.direction !== "out" || m.status !== "unverified" || m.kind !== "relay") return false;
  if (projectId !== undefined && m.projectId !== projectId) return false;
  if (!m.attachments?.length) return true;
  return new Date(now).getTime() - Date.parse(m.sentAt) <= RECEIVED_FILES_DAYS * 86_400_000;
}

// Whether the owner can confirm a held message is really from who it names
// ("It's from …"; the button and the confirm route share it): incoming mail
// held as `unverified`, a reply or mail to julian@, whose From line named one
// sender when it arrived (a reply's stored `singleSender`; the Worker never
// files mail to julian@ whose line names more than one), from the client's
// address or a second photographer's. The stored From is never re-checked.
export function canConfirm(
  m: Pick<ClientMessage, "direction" | "status" | "kind" | "fromAddr" | "singleSender">,
  people: ThreadPeople,
): boolean {
  if (m.direction !== "in" || m.status !== "unverified") return false;
  if (m.kind !== "reply" && m.kind !== "direct") return false;
  if (m.kind === "reply" && m.singleSender !== true) return false;
  const from = addressOf(m.fromAddr ?? "");
  if (!from.includes("@")) return false;
  return from === addressOf(people.client.email) || people.photographers.some((p) => addressOf(p.email) === from);
}

// A sender as the owner's thread names them: the display name, else the
// address ("Riverside Venue <events@x.com>" → "Riverside Venue").
export function senderLabel(fromAddr?: string): string {
  if (!fromAddr) return "Someone else";
  const name = fromAddr.replace(/<[^>]*>/, "").replace(/"/g, "").trim();
  return name || addressOf(fromAddr);
}
