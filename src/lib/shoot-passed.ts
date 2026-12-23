// Whether a project's shoot is over though its status never moved past it.
// In a file of its own, since the Today list (today.ts), the next steps
// (next-step.ts, which reads today.ts) and the store (clients.ts) all ask.
// Pure.

import { daysBetween, eventDay } from "./field-format";

// The statuses a project can still hold after its shoot when no week-of or
// thank-you email moved it on.
const BEFORE_SHOOT = ["contract-signed", "planning", "scheduled"];

// A project whose shoot is past while its status still reads as before it:
// the client's page shows what comes after (the editing step), its status
// reads Captured and its tracker moves to Editing, the owner's step is the
// thank-you, and Today asks for it. For the client, a date still being
// reserved comes first.
export function shootPassed(p: { status?: string; eventDate?: string }, today: string): boolean {
  if (!BEFORE_SHOOT.includes(p.status ?? "")) return false;
  const shoot = eventDay(p.eventDate);
  return !!shoot && daysBetween(today, shoot) < 0;
}
