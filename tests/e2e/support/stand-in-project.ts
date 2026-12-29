// The store, for the drafter's route run outside the site: what
// draft-from-project.ts says a project reads as, and what it does with a note.
type MadeUp = { read: () => Promise<unknown>; note: (id: string, title: string) => Promise<boolean> };
const madeUp = () => (globalThis as unknown as { madeUp: MadeUp }).madeUp;

export const readPostOffer = () => madeUp().read();
export const noteJournalDraft = (id: string, title: string) => madeUp().note(id, title);
