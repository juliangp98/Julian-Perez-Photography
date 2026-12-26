// The templates for the client's eyes alone (a surprise proposal's plan). An
// email goes to the client, the partner and the Cc list, so with a partner it
// would reach (mailPeople) or anyone in Cc the send refuses one, and Compose
// leaves it out while there's such a partner. It goes under its own subject,
// never the thread's, which may name the shoot. One already sent stays out of a
// partner's portal, and out of what the drafter reads for an email others get
// too. This file imports nothing, so Compose can ask it in the browser without
// the mail code that src/lib/message-visibility.ts brings.
const CLIENT_ALONE: readonly string[] = ["surprise-plan"];
export const clientAlone = (templateId?: string | null): boolean => !!templateId && CLIENT_ALONE.includes(templateId);
export const CLIENT_ALONE_REFUSAL = {
  people:
    "That email is for the client alone. Take everyone off Cc, and leave the partner's email off this project until after the day.",
  subject: "That email needs its own subject. Turn on New subject first.",
} as const;
