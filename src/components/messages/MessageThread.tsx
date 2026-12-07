import { formatDateTime } from "@/lib/field-format";
import type { ClientMessage, MessageKind, MessageStatus } from "@/lib/messages";
import { linkParts } from "@/lib/linkify";
import {
  canConfirm,
  canRelease,
  fromClient,
  senderLabel,
  visibleToClient,
  WENT_OUT,
} from "@/lib/message-visibility";
import { addressOf } from "@/lib/email/inbound";
import { alertSenderName, clientFirst, type ThreadPeople } from "@/lib/email/thread-mail";
import ConfirmHeldMessage from "./ConfirmHeldMessage";
import ReleaseHeldReply from "./ReleaseHeldReply";

// A project's messages, oldest first. The owner sees everything, including
// what was held or not forwarded, with why in each row's detail. Mail from
// anyone other than the client, and his own mail that went out but that the
// client can't see (a Gmail reply filed when it reached only a venue), is
// marked as not shown to the client. On a held reply of his he can release it
// to the client (canRelease), and on a held message from the client or a
// second photographer he can confirm it's theirs (canConfirm). The client
// sees only what passed between them (the server already filters that for
// the client view). Web addresses in a message are links.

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
};

const TONE = {
  muted: "text-muted",
  good: "text-accent",
  bad: "text-danger",
};

// Who a held message's confirm button names: the client's first name, or the
// second photographer's name or address.
function heldSender(m: ClientMessage, people: ThreadPeople): string {
  const from = addressOf(m.fromAddr ?? "");
  const photographer = people.photographers.find((p) => addressOf(p.email) === from);
  return photographer ? alertSenderName(photographer, "photographer") : clientFirst(people.client);
}

export default function MessageThread({
  messages,
  viewer,
  clientLabel,
  clientEmail,
  owner,
}: {
  messages: ClientMessage[];
  viewer: "owner" | "client";
  clientLabel: string;
  // The address on the project, so the owner's view can tell the client's
  // mail from someone else's.
  clientEmail?: string;
  // For the owner's view: the project, its people (the client and the second
  // photographers) and the time the page was drawn, for the release and
  // confirm buttons.
  owner?: { projectId: string; people: ThreadPeople; now: number };
}) {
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
        const someoneElse = viewer === "owner" && !fromStudio && !fromClient(m, clientEmail);
        // His own mail that went out but that the client can't see.
        const notToClient =
          viewer === "owner" && fromStudio && WENT_OUT.includes(m.status) && !visibleToClient(m, clientEmail);
        const who = fromStudio
          ? viewer === "owner"
            ? "You"
            : "Julian"
          : viewer === "client"
            ? "You"
            : someoneElse
              ? senderLabel(m.fromAddr)
              : clientLabel;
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
                {(someoneElse || notToClient) && <span className="text-muted"> · Not shown to the client</span>}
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
            {viewer === "owner" && m.ccAddr && <p className="mt-1 text-xs text-muted">Cc: {m.ccAddr}</p>}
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
            {viewer === "owner" && owner && fromStudio && m.kind === "relay" && (
              <ReleaseHeldReply
                projectId={owner.projectId}
                messageId={m.id}
                who={clientFirst(owner.people.client)}
                active={canRelease(m, owner.now, owner.projectId)}
              />
            )}
            {viewer === "owner" && owner && !fromStudio && (m.kind === "reply" || m.kind === "direct") && (
              <ConfirmHeldMessage
                projectId={owner.projectId}
                messageId={m.id}
                who={heldSender(m, owner.people)}
                active={canConfirm(m, owner.people)}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
}
