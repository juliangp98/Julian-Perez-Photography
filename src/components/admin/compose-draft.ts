// The email being written in a project's Compose panel and not sent yet, kept
// while the page stays loaded (moving between the project page's tabs and
// the site's other pages; a reload starts afresh): one per project, with the
// hand-off it was opened on (the template, link and payment in the address),
// and its Cc chips when they were edited.
// Switching tabs on the project page unmounts the panel; the Messages tab, or
// the same hand-off again (by a link or the back button), shows the email as
// it was left. A hand-off to something else opens afresh, except one to the
// template an email was started on from the Messages tab, which shows it.

export type ComposeDraftState = {
  templateId: string;
  subject: string;
  // The email as the editor holds it: HTML, compared with sameRich
  // (src/lib/rich-text.ts), never as a raw string.
  body: string;
  instructions: string;
  // The send's idempotency key for this text, so a send retried after the
  // panel was reopened (its first reply lost, or still on the way) goes once.
  sendKey: string;
  // The text began as an AI draft (edited since or not).
  aiDrafted?: boolean;
  // It was filled or drafted from the code's prices, with Studio not read.
  oldPrices?: boolean;
  // The New subject switch: on, it goes under the typed subject and starts a
  // new conversation; off, as "Re: <thread subject>" when the thread has one.
  newSubject?: boolean;
  // The Cc chips, only when they were edited: an unedited list follows the
  // project's saved one, so a kept email can't bring back an address taken
  // off since. `keep` is the chips ticked to keep on the project.
  cc?: string[];
  keep?: string[];
};

// The Messages tab's own address names no hand-off.
export const NO_HANDOFF = "|";

// The payment a hand-off names (the address's `pay`), so an AI draft of an
// email kept from another opening names the payment that email is about.
export const handoffPay = (handoff: string) => handoff.split("|")[2] || undefined;

const drafts = new Map<string, { handoff: string; draft: ComposeDraftState }>();

export const composeDraft = {
  // The kept email to show for this opening of the panel, and the hand-off to
  // keep it under.
  resume(projectId: string, handoff: string): { handoff: string; draft?: ComposeDraftState } {
    const kept = drafts.get(projectId);
    if (!kept) return { handoff };
    // The same hand-off, the tab's own address, or a hand-off to the template
    // the email was started on there.
    const sameTemplate = kept.handoff === NO_HANDOFF && handoff === `${kept.draft.templateId}|`;
    if (kept.handoff === handoff || handoff === NO_HANDOFF || sameTemplate) return kept;
    return { handoff };
  },
  // The kept email, whatever it was opened on.
  peek: (projectId: string) => drafts.get(projectId),
  set: (projectId: string, handoff: string, draft: ComposeDraftState) =>
    void drafts.set(projectId, { handoff, draft }),
  // Once it has been sent, the panel opens afresh.
  clear: (projectId: string) => void drafts.delete(projectId),
  // A kept email on a template the project has changed under (the recap,
  // after the call summary is edited) opens afresh from the new facts.
  dropTemplate(projectId: string, template: string) {
    if (drafts.get(projectId)?.draft.templateId === template) drafts.delete(projectId);
  },
};
