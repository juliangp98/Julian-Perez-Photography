// POST /api/admin/messages/move: owner-only. Moves one message on a
// project's thread (`projectId`, the project the page shows) to another
// project (`to`, its id), or starts a new project for its sender and moves it
// there (`to: "new"`). Both live in src/lib/message-move.ts.
//   - Move: mail in (a reply, mail to julian@) and Julian's mail filed or
//     sent from Gmail move to any project; a portal post or a repeat inquiry
//     only to a project its writer is the client or the partner on. The
//     site's sends and Julian's own portal posts stay. The status and every
//     other column stay, a note on each project names the other, and nothing
//     is sent. Pressed twice, the second answers 200 with `repeated`. Refused:
//     the project itself (422), a project that's gone (404), a message that
//     isn't there (404), one on a third project since the page was drawn
//     (409), and a kind or a writer that can't go there (422).
//   - New project: on a reply or mail to julian@ that wasn't dropped. The
//     project is keyed by the email the message came from, so a second press
//     or a retry makes no second one, and is assessed as an emailed inquiry
//     is, after the answer. Refused (422, nothing written): the email that
//     started this project, any other kind, a sender that isn't one plain
//     address or is the studio's own; a message on another project now is
//     409.
// Answers { ok, projectId, label } (with `repeated` when it was there
// already) or { error }.

export const runtime = "nodejs";

import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { moveMessage, newProjectFromMessage } from "@/lib/message-move";

const schema = z.object({
  projectId: z.string().uuid(),
  messageId: z.string().uuid(),
  to: z.union([z.string().uuid(), z.literal("new")]),
});

export const POST = defineRoute({
  route: "admin/messages/move",
  auth: "admin",
  rateLimit: { max: 30, windowMs: 60_000 },
  schema,
  run: async ({ projectId, messageId, to }) => {
    const answer =
      to === "new" ? await newProjectFromMessage(projectId, messageId) : await moveMessage(projectId, to, messageId);
    return answer.ok ? answer : apiError(answer.status, answer.error);
  },
});
