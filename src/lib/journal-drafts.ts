// Server-only: what the alert about new answers says when they bring a no or a
// limit on sharing to a project that a journal post was drafted from: each draft
// by its title and day, and what to do if one is posted. The project's own page
// lists the same ones (SharingOnline).

import "server-only";
import * as Sentry from "@sentry/nextjs";
import { getClientFull, listSharingNear } from "@/lib/clients";
import { TAKE_DOWN, draftLine } from "@/lib/journal-words";
import { plainError } from "@/lib/plain-error";
import { sessionName } from "@/lib/project-name";
import { sharingSaid, sharingView } from "@/lib/sharing-words";

// The line, or undefined when the answers say nothing against sharing, when he
// has already checked those words with them, or when nothing was drafted. `held`
// reads the ones waiting for review. Never throws: the alert goes either way.
export async function takeDownLine(projectId: string | null, held: boolean, route: string): Promise<string | undefined> {
  if (!projectId) return undefined;
  try {
    const record = await getClientFull(projectId);
    if (!record) return undefined;
    const said = sharingSaid(held ? record.questionnairePending : record.questionnaireSnapshot);
    if (!said || said.kind === "yes") return undefined;
    const alone = sharingView(record, [], sessionName);
    if (!held && alone.check !== "waiting") return undefined;
    const { drafts } = sharingView(record, await listSharingNear(record, record.bundleId), sessionName);
    if (!drafts.length) return undefined;
    return `These answers say something about sharing online. Journal posts drafted from this project: ${drafts.map(draftLine).join("; ")}. ${TAKE_DOWN}`;
  } catch (err) {
    const plain = plainError("Reading the journal posts drafted from a project failed", err);
    Sentry.captureException(plain, { tags: { route, stage: "journal-drafts" }, level: "warning" });
    return undefined;
  }
}
