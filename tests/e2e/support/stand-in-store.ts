// What src/lib/journal-read.ts reads of the store, stood in for, for a read run
// outside the site (read-booking-post.ts): a booking of two made-up sessions
// whose own answers about sharing come, or can't be read.
import { peopleBySession } from "../../../src/lib/message-visibility";
import { projectPeople } from "../../../src/lib/project-people";
import type { Seed } from "./made-up-posts";

type MadeUp = { sessions: Seed[]; answers: Record<string, unknown> | null; near?: Record<string, Seed[]> };
const madeUp = () => (globalThis as unknown as { madeUp: MadeUp }).madeUp;
// As the shared read of a booking gives them: with no answer about sharing.
const shared = () => madeUp().sessions.map(({ onlineSharing, ...rest }) => (void onlineSharing, rest));

export const getClientFull = async (id: string) => madeUp().sessions.find((s) => s.id === id) ?? null;
export const listBookingMembers = async () => shared();
export const listSharingNear = async ({ id }: { id: string }) => madeUp().near?.[id] ?? [];
export const listShotProjects = async () => madeUp().sessions;
export const bookingWithSessions = async () => ({ booking: { id: "booking", label: "Their secret booking" }, sessions: shared() });
export const listBookingMessages = async (record: Seed) => ({ messages: [], rowPeople: peopleBySession(record.id, projectPeople(record)) });
export async function withSessionSharing(sessions: Seed[]) {
  const { answers } = madeUp();
  if (!answers) throw Object.assign(new Error(`Couldn't read ${JSON.stringify(sessions)}`), { code: "57014" });
  return sessions.map((s) => ({ ...s, onlineSharing: answers[s.id] }));
}
