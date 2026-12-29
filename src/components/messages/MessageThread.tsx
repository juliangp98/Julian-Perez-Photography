import { formatDateTime } from "@/lib/field-format";
import type { ClientMessage, MessageKind, MessageStatus } from "@/lib/messages";
import { bookingPair, samePair } from "@/lib/bookings";
import type { MoveTarget } from "@/lib/clients";
import type { SiteWords } from "@/lib/rich-text";
import {
  addressOf,
  askedPeople,
  canConfirm,
  canMove,
  canRelease,
  canStartProject,
  CONFIRMABLE_KINDS,
  fromClient,
  messageBody,
  MOVABLE_POST_KINDS,
  moveNoun,
  movesTo,
  needsAttention,
  peopleAt,
  recipientLabels,
  recipientTitle,
  releaseTarget,
  senderLabel,
  visibleToClient,
  WENT_OUT,
  type PeopleFor,
} from "@/lib/message-visibility";
import type { ThreadItem } from "@/lib/thread-events";
import { firstName } from "@/lib/project-name";
import { personFor, withoutPartner } from "@/lib/project-people";
import { alertSenderName, clientFirst, partnerFirst, peopleNames, type ThreadPeople } from "@/lib/email/thread-mail";
import Badge from "@/components/ui/Badge";
import RichText from "@/components/ui/RichText";
import ConfirmHeldMessage from "./ConfirmHeldMessage";
import EventRow from "./EventRow";
import ExpandAll from "./ExpandAll";
import MoveMessage, { type MoveOption } from "./MoveMessage";
import ReleaseHeldReply from "./ReleaseHeldReply";
import ReplyButton from "./ReplyButton";
import RowActions from "./RowActions";
import ThreadRow from "./ThreadRow";
import ThreadStatus from "./ThreadStatus";

// A project's thread, newest first: its messages, each a row that opens
// (ThreadRow), with the project's events among them by time (EventRow,
// threadEvents). The page hands over the items already merged, ordered and
// filtered (threadItems, `?show=`). A closed row shows its header and a
// one-line start; the newest message starts open, and for the owner so do
// the row Reply answers (`replyId`) and any row with an action waiting
// (canConfirm, canRelease). "Expand all" opens every row (ExpandAll).
//
// The owner sees everything, including what was held or not forwarded, with
// why in each row's detail and any delivery note under its status; a status
// that needs him (needsAttention) is drawn as a Badge. Each row names who
// wrote it, read from its sender's address against the project as it is now:
// for the owner the client by name, "Sam (partner)", "planner@x.com (Cc)", a
// second photographer by the name their mail gave, and anyone else (a
// stranger, a person taken off the project) by their bare address rather
// than a header's display name (a From line with no address in it reads as
// written). A row the couple can't see is marked "Not shown to the client",
// on its closed face too: mail from anyone but the couple that their portal
// doesn't show (a Cc person's mail the couple wasn't on, a second
// photographer's, a stranger's), and his own mail that went out but that
// they can't see (a Gmail reply filed when it reached only a venue, and every
// email he sent from Gmail as julian@, which only he sees). The couple's own
// held mail shows only as held. Each row's "To: … · Cc: …" line
// (recipientLabels; `studio` is the studio's own addresses, never the
// settings) reads "Sent to: …" on his mail from Gmail, whose To, Cc and Bcc
// can't be told apart. On a held reply of his the owner can release it to the
// people it was held for who are still on the project, with anyone it won't
// reach named under the button (releaseTarget), and on a held message from
// one of the project's people (a reply, mail to julian@, or a repeat inquiry
// sent without the project's link) he can confirm it's theirs (canConfirm).
// Every row that can move (canMove) offers Move, to the projects it can go to
// (movesTo, from the owner's `targets`), and mail someone sent here also New
// project (canStartProject). What those actions did shows on one status line
// above the thread (ThreadStatus), which outlasts the refresh.
//
// On a booking's session the owner's thread holds every session's rows
// whose pair is the page's (listBookingMessages in
// src/lib/booking-thread.ts), with `owner.people` a RowPeople: each row is
// judged, its links read and its Cc and second photographers named by its
// own session's people, while the client and the partner are named by the
// page's session's (so a person whose role differs by session carries one
// name throughout). Confirm, Release and Move act on the row's own session,
// Move's list leaves that session out, and moving within the booking keeps
// an answer to the row's alert going (`bookingId`, MoveTarget's). Reply
// opens Compose on the session that holds the answer (`replyHref`) when
// it's another session.
//
// The couple see only what passed between them (the server already filters
// that), with no actions and no badges: "You" on the reader's own rows, the
// other of the couple by first name, a Cc person by address, Julian as
// "Julian". On a booking's page the couple's thread holds every session's
// rows (bookingThreadItems in src/lib/portal-view.ts): each row is named and
// its links read by its own session's people and words (`peopleOf`,
// `wordsOf`), and with two or more sessions the session's name follows the
// time of each row and event.
//
// Both views draw a row's body alike (messageBody): what was written as HTML
// (a Compose send, a portal post, mail from a mail client) as it was
// written, unless its text still holds quoted history the row's text lost,
// and otherwise the row's text by the named-link rules. Every link opens in
// a new tab and reads its words; one that isn't the site's own (`words`,
// siteLinkWords) shows its host, address or number after them, muted,
// whoever wrote it (RichText). The closed row's line reads the same words.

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

// The list's id, which "Expand all" names. A page draws one thread.
const LIST_ID = "thread-messages";

// The people the thread reads: the client, and when known the partner, the
// Cc list and the second photographers.
type People = Pick<ThreadPeople, "client" | "partner" | "cc"> & Partial<Pick<ThreadPeople, "photographers">>;

// Who a held message's confirm button names: the client's or the partner's
// first name, a second photographer's name or address, a Cc person's
// address (`people` as the owner's thread names them, namedBy).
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
export function ownerSender(m: ClientMessage, people: People, clientLabel: string): string {
  const role = personFor(m.fromAddr, people);
  if (role === "client") return clientLabel;
  if (role === "partner" && people.partner) return `${partnerFirst(people.partner)} (partner)`;
  if (role === "photographer") return senderLabel(m.fromAddr);
  const from = addressOf(m.fromAddr ?? "");
  if (role === "cc") return `${from} (Cc)`;
  return from.includes("@") ? from : senderLabel(m.fromAddr);
}

// The people the owner's thread names a row by: its own session's Cc list and
// second photographers, with the client and the partner as the page's
// session has them (`asked`), so one person reads one way on every row.
function namedBy<P extends People>(row: P, asked: Pick<ThreadPeople, "client" | "partner">): P {
  return { ...row, client: asked.client, partner: asked.partner };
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
  items,
  replyId,
  empty,
  viewer,
  clientLabel,
  clientEmail,
  people: peopleProp,
  peopleOf,
  viewerEmail,
  studio = [],
  words: wordsProp,
  wordsOf,
  owner,
}: {
  // The thread's rows, messages and events, newest first, already filtered
  // by the page (threadItems).
  items: ThreadItem[];
  // The owner's Reply row (replyTarget): Reply shows in its opened part.
  replyId?: string;
  // What shows when there are no rows; by default, that there are no
  // messages yet.
  empty?: React.ReactNode;
  viewer: "owner" | "client";
  clientLabel: string;
  // The address on the project, when the people aren't given, so the
  // owner's view can tell the client's mail from someone else's.
  clientEmail?: string;
  // The project's people (projectPeople), for the couple's view: who wrote
  // each row and who it went to. The couple's view draws the To and Cc line
  // only when they're given.
  people?: People;
  // A thread of several projects (a booking's sessions): each row's
  // project's people, in place of `people`, by the project its item names.
  peopleOf?: (projectId: string) => People | undefined;
  // The couple's view: the address the reader signed in with, whose own rows
  // read "You".
  viewerEmail?: string;
  // The studio's own addresses (studioAddresses), which the To and Cc line
  // reads as "You" for the owner and "Julian" for the couple.
  studio?: string[];
  // The site's own links on this project and their words (siteLinkWords in
  // src/lib/project-links.ts): such a link shows no host beside it, and in
  // a row kept as text it reads these words.
  words?: SiteWords;
  // A thread of several projects: each row's project's words, in place of
  // `words`.
  wordsOf?: (projectId: string) => SiteWords | undefined;
  // For the owner's view: the page's project, its people (the client, the
  // partner, the Cc list and the second photographers; on a booking's
  // thread a RowPeople, each row's session's), whether the partner is left
  // out of what a release reaches (a surprise, `partnerLeftOut`), and the time
  // the page was drawn, for the release and confirm buttons and the badges;
  // the projects a message can move to (readMoveTargets; Move shows only when
  // they were read); on a booking's session the booking's id (`bookingId`),
  // and the address of Compose on the session that holds the answer when it
  // isn't this one (`replyHref`).
  owner?: {
    projectId: string;
    people: PeopleFor<ThreadPeople>;
    partnerLeftOut?: boolean;
    now: number;
    targets?: MoveTarget[];
    bookingId?: string;
    replyHref?: string;
  };
}) {
  // The page's session's people, which name the client and the partner on
  // the owner's thread.
  const asked = owner ? askedPeople(owner.people) : undefined;
  const onePeople: People = asked ?? peopleProp ?? { client: { email: clientEmail ?? "" } };
  // A row's people and words: its own project's on a thread of several.
  const rowPeople = (m: ClientMessage, projectId?: string): People =>
    owner ? peopleAt(owner.people, m) : (projectId && peopleOf?.(projectId)) || onePeople;
  const wordsAt = (projectId?: string) => (projectId && wordsOf ? wordsOf(projectId) : wordsProp);
  // Whether the couple's view has the people to draw a To and Cc line from.
  const peopleGiven = !!peopleProp || !!peopleOf;
  // The projects a row can move to: never its own session, and for a portal
  // post or an inquiry its writer's alone. A target in the page's booking
  // with the page's pair of addresses is marked: an answer to the row's alert
  // still goes once it's there (movedTo in src/lib/email/relay.ts).
  const targets = owner?.targets;
  const pair = bookingPair(asked?.client.email, asked?.partner?.email);
  const moveOptions = (m: ClientMessage): MoveOption[] =>
    (targets ?? [])
      .filter((t) => t.id !== m.projectId && movesTo(m, t))
      .map((t) => ({
        id: t.id,
        label: t.label,
        ...(owner?.bookingId && t.bookingId === owner.bookingId && samePair(bookingPair(t.email, t.partnerEmail), pair)
          ? { inBooking: true }
          : {}),
      }));
  // The newest message shown starts open.
  const newestId = items.find((item) => item.type === "message")?.message.id;

  const row = (m: ClientMessage, projectId?: string, session?: string) => {
    const people = rowPeople(m, projectId);
    // How the owner's thread names this row's people (namedBy).
    const named = asked ? namedBy(people, asked) : people;
    // The session the row is on, which its actions post.
    const on = m.projectId || owner?.projectId || "";
    const words = wordsAt(projectId);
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
        : ownerSender(m, named, clientLabel);
    // The couple's view draws the line once it's given the project's
    // people, so a name is never read from a client-only stand-in.
    const recipients =
      viewer === "owner" || peopleGiven
        ? recipientLabels(
            m.toAddr,
            m.ccAddr,
            named,
            viewer === "owner" ? "owner" : { email: viewerEmail ?? "" },
            studio,
            recipientTitle(m.kind),
          )
        : undefined;
    // Release, Confirm and the badge, each judged on the row's own session
    // (by its people, and against the session it's on). A surprise's partner
    // isn't one a release reaches.
    const reach = owner && (owner.partnerLeftOut ? withoutPartner(peopleAt(owner.people, m)) : owner.people);
    const release = !!reach && fromStudio && m.kind === "relay";
    const target = release ? releaseTarget(m, reach, studio) : undefined;
    // An address that's nobody's on the project now, never the left out
    // partner's.
    const notTo = release && owner ? releaseTarget(m, owner.people, studio).notTo : [];
    const status = STATUS[m.status];
    const releasable = !!owner && !!reach && canRelease(m, owner.now, reach);
    const confirmable = !!owner && canConfirm(m, owner.people);
    // A status that needs the owner is drawn as a Badge in place of its
    // muted label, so it never shows twice.
    const attention = !!owner && needsAttention(m, owner.people, owner.now);
    const isReply = !!owner && replyId === m.id;
    const body = messageBody(m, words);
    const when = formatDateTime(m.sentAt);
    return (
      <ThreadRow
        key={projectId ? `${projectId}:${m.id}` : m.id}
        open={m.id === newestId || isReply || releasable || confirmable}
        dropped={m.status === "dropped"}
        who={who}
        kind={viewer === "owner" ? KIND[m.kind] : undefined}
        notToClient={notToClient}
        when={session ? `${when} · ${session}` : when}
        status={
          viewer !== "owner" ? undefined : attention ? (
            <Badge tone={status.tone === "bad" ? "bad" : "warn"}>{status.label}</Badge>
          ) : (
            // A held row with nothing to do (a stranger's, mail filed from
            // Gmail and held) reads as muted text, so red stays for what
            // needs him.
            <span className={m.status === "unverified" ? "text-muted" : TONE[status.tone]}>{status.label}</span>
          )
        }
        recipients={recipients}
        snippet={body.snippet}
        hasFiles={m.attachments.length > 0}
      >
        {m.subject && <p className="mt-2 font-medium wrap-anywhere">{m.subject}</p>}
        {recipients && <p className="mt-0.5 text-sm text-muted wrap-anywhere">{recipients}</p>}
        {body.nodes.length > 0 && <RichText nodes={body.nodes} words={words} className="mt-1.5 max-w-[40em] leading-relaxed" />}
        {m.attachments.length > 0 && (
          <p className="mt-2 text-sm text-muted wrap-anywhere">Attachments: {m.attachments.map((a) => a.filename).join(", ")}</p>
        )}
        {viewer === "owner" && m.statusDetail && (
          <p className={`mt-2 text-sm ${TONE[status.tone]}`}>{m.statusDetail}</p>
        )}
        {viewer === "owner" && owner && (
          <RowActions
            move={
              targets &&
              canMove(m) && (
                <MoveMessage
                  projectId={on}
                  messageId={m.id}
                  noun={moveNoun(m.kind)}
                  targets={moveOptions(m)}
                  sender={canStartProject(m) ? addressOf(m.fromAddr ?? "") || undefined : undefined}
                  writer={MOVABLE_POST_KINDS.includes(m.kind) ? addressOf(m.fromAddr ?? "") || undefined : undefined}
                  alerted={ALERTED.includes(m.kind)}
                />
              )
            }
          >
            {/* On every row of a kind that can be held; the button shows only
                while the row can be released or confirmed. */}
            {target && (
              <ReleaseHeldReply
                projectId={on}
                messageId={m.id}
                who={peopleNames(named, target.to, target.cc)}
                notTo={notTo}
                active={releasable}
              />
            )}
            {!fromStudio && CONFIRMABLE_KINDS.includes(m.kind) && (
              <ConfirmHeldMessage
                projectId={on}
                messageId={m.id}
                who={heldSender(m, { ...named, photographers: named.photographers ?? [] })}
                active={confirmable}
              />
            )}
            {isReply && (
              <div className="mt-3">
                <ReplyButton href={owner.replyHref} />
              </div>
            )}
          </RowActions>
        )}
      </ThreadRow>
    );
  };

  const thread = items.length ? (
    <>
      <ExpandAll list={LIST_ID} />
      <ol id={LIST_ID} className="divide-y divide-border border-y border-border" aria-label="Messages">
        {items.map((item) =>
          item.type === "message" ? (
            row(item.message, item.projectId, item.session)
          ) : (
            <EventRow
              key={item.projectId ? `${item.projectId}:${item.event.id}` : `event-${item.event.id}`}
              event={item.event}
              session={item.session}
              beside={!!newestId}
            />
          ),
        )}
      </ol>
    </>
  ) : (
    (empty ?? (
      <p className="text-muted">
        {viewer === "owner"
          ? "No messages yet. Emails sent from here, replies, and portal messages all land on this thread."
          : "No messages yet."}
      </p>
    ))
  );

  // The owner's actions report to the status line, which stays put above
  // the thread whatever the refresh or the filter leaves in it, the empty
  // text included. The couple's thread has no actions, so no line.
  return owner ? <ThreadStatus>{thread}</ThreadStatus> : <div>{thread}</div>;
}
