// Moving a message on a project's thread to another project, and starting a
// new project from one: "Move" and "New project from this message" on
// Julian's view of the thread (POST /api/admin/messages/move).
//
// Mail moves to any project: mail in (a reply, mail to julian@) and Julian's
// own mail filed or sent from Gmail. A portal post or a repeat inquiry moves
// only to a project its writer is the client or the partner on, so it still
// shows there and counts as the couple writing (movesTo). The site's sends
// and Julian's own portal posts went from their project, under its reply
// address, and stay. A move is one guarded update (moveMessageRow): the row's
// status and every other column stay, a note on each project names the
// other, and nothing is sent. Mail to the old project's reply+ or log+
// address still files there, while a reply naming the moved message follows
// it (findProjectByMessageIds reads the row where it is now).
//
// New project makes a project for the sender of mail someone sent here (a
// reply or mail to julian@, not dropped), keyed by the email it came from
// (source_mail_id), so a second press or a retry after a failed move makes no
// second project. The message then moves onto it, and it is assessed as an
// emailed inquiry is, unless it has an assessment already. Nothing is sent. The day's cap on emailed inquiries
// isn't checked, though the project counts toward it.

import "server-only";
import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { addNote, createProjectFromMessage, getClientFull, projectMadeFromMail, saveAiResult } from "@/lib/clients";
import { getMessage, getThreadProject, moveMessageRow, type ClientMessage, type ThreadProject } from "@/lib/messages";
import { canMove, canStartProject, moveNoun, movesTo, senderLabel } from "@/lib/message-visibility";
import { projectDisplayName } from "@/lib/project-name";
import { isStudioAddress } from "@/lib/project-people";
import { addressOf, displayName, mailHash, mailKeyHash, plainAddress } from "@/lib/email/inbound";
import { studioMatch } from "@/lib/email/email-helpers";
import { getSiteSettings } from "@/lib/content";
import { assessInquiry } from "@/lib/ai/assess-inquiry";
import { aiBasis } from "@/lib/ai/project-context";

const ROUTE = "admin/messages/move";

// What a move or a new project answers: where the message is now (with that
// project's label, and `repeated` when it was there already), or why not.
export type MoveAnswer =
  | { ok: true; projectId: string; label: string; repeated?: true }
  | { ok: false; status: 404 | 409 | 422 | 500; error: string };

// What each refusal says, as the route answers it and the row's line shows it.
const MOVE_REFUSALS = {
  same: "It's already on this project.",
  targetGone: "That project isn't there any more.",
  noMessage: "There's no message with that id.",
  elsewhere: "It's on another project now. Reload the page.",
  stays: "Only mail filed here can move. Messages the site or you sent from here stay on their project.",
  notTheirs: "A portal message or an inquiry moves only to a project its writer is on.",
  moveFailed: "Couldn't move it. Try again.",
  startedHere: "This email already started this project.",
  notMailIn: "Only an email someone sent here can start a project.",
  notPlain: "The sender's address isn't one plain address, so it can't start a project.",
  studio: "That's one of the studio's own addresses.",
  startFailed: "Couldn't start the project. Try again.",
} as const;

const refuse = (status: 404 | 409 | 422 | 500, error: string): MoveAnswer => ({ ok: false, status, error });

// The longest subject a note quotes, and the most of a message a new
// project keeps as its inquiry (as an emailed inquiry keeps it).
const SUBJECT_MAX = 80;
export const INQUIRY_MAX = 5000;

// A project as the notes, the confirm and the success line name it.
const labelOf = (project: ThreadProject | null): string => (project ? projectDisplayName(project) : "another project");

// A message's subject as a note quotes it: on one line, "(no subject)" when
// blank, cut to 80 characters.
function quoted(subject: string | undefined): string {
  const line = (subject ?? "").replace(/\s+/g, " ").trim();
  if (!line) return "(no subject)";
  return line.length > SUBJECT_MAX ? `${line.slice(0, SUBJECT_MAX - 1).trimEnd()}…` : line;
}

// A dated note on a project's activity log. A note that fails is reported
// and the move still stands.
async function note(projectId: string, text: string): Promise<void> {
  try {
    await addNote(projectId, text);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: ROUTE, stage: "note" }, level: "warning" });
  }
}

// Why a row can't move from `from` to `to` (or that it is there already),
// read as the move route answers it; undefined when it can.
function moveRefusal(row: ClientMessage | null, from: string, target: ThreadProject): MoveAnswer | undefined {
  if (!row) return refuse(404, MOVE_REFUSALS.noMessage);
  if (row.projectId === target.id) return { ok: true, projectId: target.id, label: labelOf(target), repeated: true };
  if (row.projectId !== from) return refuse(409, MOVE_REFUSALS.elsewhere);
  if (!canMove(row)) return refuse(422, MOVE_REFUSALS.stays);
  if (!movesTo(row, target)) return refuse(422, MOVE_REFUSALS.notTheirs);
  return undefined;
}

// Moves a message from project `from` to project `to`, with a note on each
// naming the other. Pressed twice, the second answers `repeated` and notes
// nothing. When the guarded update finds nothing (the row moved or went
// meanwhile), the row is read again and answered by the same rules.
export async function moveMessage(from: string, to: string, messageId: string): Promise<MoveAnswer> {
  if (to === from) return refuse(422, MOVE_REFUSALS.same);
  try {
    const [target, origin] = await Promise.all([getThreadProject(to), getThreadProject(from)]);
    if (!target) return refuse(404, MOVE_REFUSALS.targetGone);
    for (let attempt = 0; attempt < 2; attempt++) {
      const row = await getMessage(messageId);
      const refused = moveRefusal(row, from, target);
      if (refused) return refused;
      const moved = await moveMessageRow(messageId, from, to);
      if (!moved) continue;
      const noun = moveNoun(moved.kind);
      const subject = quoted(moved.subject);
      const label = labelOf(target);
      await note(from, `${noun} moved to ${label}: "${subject}".`);
      await note(to, `${noun} moved here from ${labelOf(origin)}: "${subject}".`);
      return { ok: true, projectId: to, label };
    }
    return refuse(409, MOVE_REFUSALS.elsewhere);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: ROUTE, stage: "move" } });
    return refuse(500, MOVE_REFUSALS.moveFailed);
  }
}

// The email a message came from, as a project made from it is keyed: the
// hash its mail key ends with (mailKeyHash, the one the Email Worker keys a
// new inquiry by), else of its Message-ID, else the row itself.
function sourceMailOf(row: ClientMessage): string {
  return mailKeyHash(row.idempotencyKey) ?? mailHash(row.messageId) ?? `row-${row.id}`;
}

// Starts a new project for the sender of a message on project `from` and
// moves the message there. A project its email made already is used again:
// pressed twice, the second answers `repeated`; after a move that failed,
// the retry moves it onto that project. Refused, with nothing written, for
// the email that started `from` itself, a message on another project now,
// anything but mail someone sent here, and a sender that isn't one plain
// address or is the studio's own.
export async function newProjectFromMessage(from: string, messageId: string): Promise<MoveAnswer> {
  let stage: "new-project" | "move" = "new-project";
  try {
    const row = await getMessage(messageId);
    if (!row) return refuse(404, MOVE_REFUSALS.noMessage);
    const sourceMailId = sourceMailOf(row);
    const made = await projectMadeFromMail(sourceMailId);
    if (made && row.projectId === made) {
      if (made === from) return refuse(422, MOVE_REFUSALS.startedHere);
      return { ok: true, projectId: made, label: labelOf(await getThreadProject(made)), repeated: true };
    }
    if (row.projectId !== from) return refuse(409, MOVE_REFUSALS.elsewhere);
    if (!canStartProject(row)) return refuse(422, MOVE_REFUSALS.notMailIn);
    const sender = addressOf(row.fromAddr ?? "");
    if (!plainAddress(sender)) return refuse(422, MOVE_REFUSALS.notPlain);
    if (isStudioAddress(sender, studioMatch(await getSiteSettings()))) return refuse(422, MOVE_REFUSALS.studio);

    // The sender's display name from the stored From line, and the message as
    // the new project's inquiry.
    const name = displayName(senderLabel(row.fromAddr));
    const message = (row.bodyText ?? "").slice(0, INQUIRY_MAX);
    const project = made
      ? { id: made, made: false }
      : await createProjectFromMessage({
          email: sender,
          name,
          message,
          sourceMailId,
          note: `Started from an email on ${labelOf(await getThreadProject(from))}.`,
        });
    if (!project) return refuse(500, MOVE_REFUSALS.startFailed);
    // A project made here is named as the store names it: the sender's name,
    // no service or date yet.
    const label = project.made
      ? projectDisplayName({ clientName: name ?? undefined })
      : labelOf(await getThreadProject(project.id));

    stage = "move";
    const moved = await moveMessageRow(row.id, from, project.id);
    if (!moved) {
      const now = await getMessage(row.id);
      if (!now) return refuse(404, MOVE_REFUSALS.noMessage);
      if (now.projectId !== project.id) return refuse(409, MOVE_REFUSALS.elsewhere);
      return { ok: true, projectId: project.id, label, repeated: true };
    }
    await note(from, `Email moved to a new project for ${sender}: "${quoted(row.subject)}".`);
    if (message.trim()) assessLater(project.id, name, message, { unlessAssessed: !project.made });
    return { ok: true, projectId: project.id, label };
  } catch (err) {
    Sentry.captureException(err, { tags: { route: ROUTE, stage } });
    return refuse(500, stage === "move" ? MOVE_REFUSALS.moveFailed : MOVE_REFUSALS.startFailed);
  }
}

// The assessment a new project gets, as an emailed inquiry's (newInquiry in
// src/lib/email/direct.ts), once the answer has gone. A project an earlier
// call made (whose own move never happened, or lost to this one) is assessed
// only while it has no assessment yet (`unlessAssessed`), so one the Email
// Worker made and assessed from the same email keeps its own. The Email
// Worker's own retry, writing an emailed inquiry's founding row, uses it the
// same way (fileOn in src/lib/email/direct.ts).
export function assessLater(
  projectId: string,
  name: string | null,
  message: string,
  { unlessAssessed, route = ROUTE }: { unlessAssessed: boolean; route?: string },
): void {
  after(async () => {
    try {
      if (unlessAssessed && (await getClientFull(projectId))?.aiResults?.triage) return;
      const result = await assessInquiry({ clientName: name ?? undefined, message });
      if (result) await saveAiResult(projectId, "triage", { result, at: new Date().toISOString(), basis: aiBasis(message) });
    } catch (err) {
      Sentry.captureException(err, { tags: { route, stage: "triage" }, level: "warning" });
    }
  });
}
