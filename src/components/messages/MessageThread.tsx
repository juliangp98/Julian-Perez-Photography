import { formatDateTime } from "@/lib/field-format";
import type { ClientMessage, MessageKind, MessageStatus } from "@/lib/messages";
import type { MoveTarget } from "@/lib/clients";
import { linkParts } from "@/lib/linkify";
import {
  canConfirm,
  canMove,
  canRelease,
  canStartProject,
  CONFIRMABLE_KINDS,
  fromClient,
  MOVABLE_POST_KINDS,
  moveNoun,
  movesTo,
  recipientLabels,
  recipientTitle,
  releaseTarget,
  senderLabel,
  visibleToClient,
  WENT_OUT,
} from "@/lib/message-visibility";
import { addressOf } from "@/lib/email/inbound";
import { firstName } from "@/lib/project-name";
import { personFor } from "@/lib/project-people";
import { alertSenderName, clientFirst, partnerFirst, peopleNames, type ThreadPeople } from "@/lib/email/thread-mail";
import ConfirmHeldMessage from "./ConfirmHeldMessage";
import MoveMessage, { type MoveOption } from "./MoveMessage";
import ReleaseHeldReply from "./ReleaseHeldReply";

// A project's messages, oldest first. The owner sees everything, including
// what was held or not forwarded, with why in each row's detail and any
// delivery note under its status. Each row names who wrote it, read from its
// sender's address against the project as it is now: for the owner the
// client by name, "Sam (partner)", "planner@x.com (Cc)", a second
// photographer by the name their mail gave, and anyone else (a stranger, a
// person taken off the project) by their bare address rather than a header's
// display name (a From line with no address in it reads as written). A row the couple can't see is marked "Not shown to the
// client": mail from anyone but the couple that their portal doesn't show (a
// Cc person's mail the couple wasn't on, a second photographer's, a
// stranger's), and his own mail that went out but that they can't see (a
// Gmail reply filed when it reached only a venue, and every email he sent
// from Gmail as julian@, which only he sees). The couple's own held
// mail shows only as held. Under the header, each row's
// "To: … · Cc: …" line (recipientLabels; `studio` is the studio's own
// addresses, never the settings), which reads "Sent to: …" on his mail from
// Gmail, whose To, Cc and Bcc can't be told apart. On a held reply of his the
// owner can release it to the people it was held for who are still on the
// project, with anyone it won't reach named under the button
// (releaseTarget), and on a held message from one of the project's people (a
// reply, mail to julian@, or a repeat inquiry sent without the project's
// link) he can confirm it's theirs (canConfirm). Every row that can move (canMove)
// offers Move, to the projects it can go to (movesTo, from the owner's
// `targets`), and mail someone sent here also New project (canStartProject).
// The couple see only what passed between them (the
// server already filters that): "You" on the reader's own rows, the other of
// the couple by first name, a Cc person by address, Julian as "Julian". Web
// addresses in a message are links.

const STATUS: Record<MessageStatus, { label: string; tone: "muted" | "good" | "bad" }> = {
  sent: { label: "Sent", tone: "muted" },
  delivered: { label: "Delivered", tone: "good" },
  delayed: { label: "Delayed", tone: "muted" },
  bounced: { label: "Bounced", tone: "bad" },
  complained: { label: "Marked as spam", tone: "bad" },
  failed: { label: "Not sent", tone: "bad" },
  received: { label: "Received", tone: "muted" },
  unverified: { label: "Held for review", tone: "bad" },
  dropped: { label: "Not forwarded", tone: "muted" },
};

const KIND: Record<MessageKind, string> = {
  compose: "Email",
  update: "Project update",
  confirmation: "Confirmation",
  relay: "Reply from Gmail",
  reply: "Reply",
  portal: "Portal",
  imported: "Filed from Gmail",
  inquiry: "Inquiry form",
  direct: "Email to julian@",
  gmail: "Sent from Gmail",
};

// The rows that had an alert in Julian's Gmail: an answer to that alert goes
// to the project the alert was about, so Move warns that one sent after the
// move won't go.
const ALERTED: MessageKind[] = ["reply", "portal", "inquiry"];

const TONE = {
  muted: "text-muted",
  good: "text-accent",
  bad: "text-danger",
};

// The people the thread reads: the client, and when known the partner, the
// Cc list and the second photographers.
type People = Pick<ThreadPeople, "client" | "partner" | "cc"> & Partial<Pick<ThreadPeople, "photographers">>;

// Who a held message's confirm button names: the client's or the partner's
// first name, a second photographer's name or address, a Cc person's
// address.
function heldSender(m: ClientMessage, people: ThreadPeople): string {
  const from = addressOf(m.fromAddr ?? "");
  const role = personFor(from, people);
  if (role === "partner" && people.partner) return partnerFirst(people.partner);
  if (role === "cc") return from;
  const photographer = people.photographers.find((p) => addressOf(p.email) === from);
  return photographer ? alertSenderName(photographer, "photographer") : clientFirst(people.client);
}

// Who wrote an incoming row, as the owner reads it: the client by the
// project's label, the partner as "Sam (partner)", a Cc person by address
// with "(Cc)", a second photographer by the name their mail gave, and anyone
// with no role on the project by their bare address, so a stranger's or a
// removed person's own display name never names them. A row with no sender
// reads "Someone else", and a From line that holds no address at all (a
// forwarded block's "From: Riverside Venue") reads as written (senderLabel).
function ownerSender(m: ClientMessage, people: People, clientLabel: string): string {
  const role = personFor(m.fromAddr, people);
  if (role === "client") return clientLabel;
  if (role === "partner" && people.partner) return `${partnerFirst(people.partner)} (partner)`;
  if (role === "photographer") return senderLabel(m.fromAddr);
  const from = addressOf(m.fromAddr ?? "");
  if (role === "cc") return `${from} (Cc)`;
  return from.includes("@") ? from : senderLabel(m.fromAddr);
}

// Who wrote an incoming row, as one of the couple reads it: "You" for their
// own, the other of the couple by first name, anyone else by address. With
// no reader named, every row of theirs reads "You".
function coupleSender(m: ClientMessage, people: People, reader?: string): string {
  if (!reader) return "You";
  const from = addressOf(m.fromAddr ?? "");
  if (from && from === addressOf(reader)) return "You";
  const role = personFor(from, people);
  if (role === "client") return firstName(people.client.name) ?? from;
  if (role === "partner" && people.partner) return firstName(people.partner.name) ?? from;
  return from || "Someone else";
}

export default function MessageThread({
  messages,
  viewer,
  clientLabel,
  clientEmail,
  people: peopleProp,
  viewerEmail,
  studio = [],
  owner,
}: {
  messages: ClientMessage[];
  viewer: "owner" | "client";
  clientLabel: string;
  // The address on the project, when the people aren't given, so the
  // owner's view can tell the client's mail from someone else's.
  clientEmail?: string;
  // The project's people (projectPeople), for the couple's view: who wrote
  // each row and who it went to. The couple's view draws the To and Cc line
  // only when they're given.
  people?: People;
  // The couple's view: the address the reader signed in with, whose own rows
  // read "You".
  viewerEmail?: string;
  // The studio's own addresses (studioAddresses), which the To and Cc line
  // reads as "You" for the owner and "Julian" for the couple.
  studio?: string[];
  // For the owner's view: the project, its people (the client, the partner,
  // the Cc list and the second photographers) and the time the page was
  // drawn, for the release and confirm buttons, and the projects a message
  // can move to (listMoveTargets; Move shows only when they were read).
  owner?: { projectId: string; people: ThreadPeople; now: number; targets?: MoveTarget[] };
}) {
  const people: People = owner?.people ?? peopleProp ?? { client: { email: clientEmail ?? "" } };
  // Every target as the Move list shows it, once, for the rows that can go
  // anywhere; a portal post or an inquiry gets its writer's alone.
  const targets = owner?.targets;
  const everywhere: MoveOption[] | undefined = targets?.map((t) => ({ id: t.id, label: t.label }));
  const moveOptions = (m: ClientMessage): MoveOption[] => {
    const fits = (targets ?? []).filter((t) => movesTo(m, t));
    return everywhere && fits.length === everywhere.length ? everywhere : fits.map((t) => ({ id: t.id, label: t.label }));
  };
  if (!messages.length) {
    return (
      <p className="text-sm text-muted">
        {viewer === "owner"
          ? "No messages yet. Emails sent from here, replies, and portal messages all land on this thread."
          : "No messages yet."}
      </p>
    );
  }

  return (
    <ol className="space-y-3" aria-label="Messages">
      {messages.map((m) => {
        const fromStudio = m.direction === "out";
        // Incoming mail the couple's portal doesn't show, and his own mail
        // that went out but that they can't see.
        const notToClient =
          viewer === "owner" &&
          (fromStudio
            ? WENT_OUT.includes(m.status) && !visibleToClient(m, people)
            : !fromClient(m, people) && !visibleToClient(m, people));
        const who = fromStudio
          ? viewer === "owner"
            ? "You"
            : "Julian"
          : viewer === "client"
            ? coupleSender(m, people, viewerEmail)
            : ownerSender(m, people, clientLabel);
        // The couple's view draws the line once it's given the project's
        // people, so a name is never read from a client-only stand-in.
        const recipients =
          viewer === "owner" || peopleProp
            ? recipientLabels(
                m.toAddr,
                m.ccAddr,
                people,
                viewer === "owner" ? "owner" : { email: viewerEmail ?? "" },
                studio,
                recipientTitle(m.kind),
              )
            : undefined;
        const target = owner && fromStudio && m.kind === "relay" ? releaseTarget(m, owner.people, studio) : undefined;
        const status = STATUS[m.status];
        return (
          <li
            key={m.id}
            className={`rounded-lg border border-border p-4 ${fromStudio ? "bg-white" : "bg-background"} ${m.status === "dropped" ? "opacity-60" : ""}`}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs">
              <span>
                <span className="font-medium text-foreground">{who}</span>
                {viewer === "owner" && <span className="text-muted"> · {KIND[m.kind]}</span>}
                {notToClient && <span className="text-muted"> · Not shown to the client</span>}
              </span>
              <span className="text-muted">
                {formatDateTime(m.sentAt)}
                {viewer === "owner" && (
                  <>
                    {" · "}
                    <span className={TONE[status.tone]}>{status.label}</span>
                  </>
                )}
              </span>
            </div>
            {m.subject && <p className="mt-2 text-sm font-medium">{m.subject}</p>}
            {recipients && <p className="mt-1 text-xs text-muted">{recipients}</p>}
            {m.bodyText && (
              <p className="mt-1 text-sm whitespace-pre-line leading-relaxed break-words">
                {linkParts(m.bodyText).map((part, i) =>
                  part.href ? (
                    <a
                      key={i}
                      href={part.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-4 hover:text-accent"
                    >
                      {part.text}
                    </a>
                  ) : (
                    part.text
                  ),
                )}
              </p>
            )}
            {m.attachments.length > 0 && (
              <p className="mt-2 text-xs text-muted">
                Attachments: {m.attachments.map((a) => a.filename).join(", ")}
              </p>
            )}
            {viewer === "owner" && m.statusDetail && (
              <p className={`mt-2 text-xs ${TONE[status.tone]}`}>{m.statusDetail}</p>
            )}
            {/* On every row of a kind that can be held, so the line saying it
                went stays after the refresh; the button shows only while
                the row can be released or confirmed. */}
            {viewer === "owner" && owner && target && (
              <ReleaseHeldReply
                projectId={owner.projectId}
                messageId={m.id}
                who={peopleNames(owner.people, target.to, target.cc)}
                notTo={target.notTo}
                active={canRelease(m, owner.now, owner.people, owner.projectId)}
              />
            )}
            {viewer === "owner" && owner && !fromStudio && CONFIRMABLE_KINDS.includes(m.kind) && (
              <ConfirmHeldMessage
                projectId={owner.projectId}
                messageId={m.id}
                who={heldSender(m, owner.people)}
                active={canConfirm(m, owner.people)}
              />
            )}
            {viewer === "owner" && owner && targets && canMove(m) && (
              <MoveMessage
                projectId={owner.projectId}
                messageId={m.id}
                noun={moveNoun(m.kind)}
                targets={moveOptions(m)}
                sender={canStartProject(m) ? addressOf(m.fromAddr ?? "") || undefined : undefined}
                writer={MOVABLE_POST_KINDS.includes(m.kind) ? addressOf(m.fromAddr ?? "") || undefined : undefined}
                alerted={ALERTED.includes(m.kind)}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
}
