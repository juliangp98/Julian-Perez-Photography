// A status picked and a follow-up being written on a project, neither saved
// yet, kept while the page stays loaded (a reload starts afresh). Their two
// controls stand in the Overview's own panel and behind the line under the
// tracker on every other tab, so moving between those unmounts them, and what
// was typed in one place is there in the other.

export type StandingDraft = {
  // The status picked, over the one the project had then: once it has moved,
  // the pick is dropped.
  status?: { picked: string; over: string };
  // The follow-up as the open editor has it, and the stored one it's a change
  // to, none being null.
  followUp?: { base: { at: string; note: string } | null; day: string; text: string };
};

const drafts = new Map<string, StandingDraft>();

export const standingDraft = {
  get: (projectId: string): StandingDraft => drafts.get(projectId) ?? {},
  keep: (projectId: string, part: StandingDraft) => void drafts.set(projectId, { ...drafts.get(projectId), ...part }),
};
