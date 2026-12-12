// The key on a project's form links (the planning questionnaire, and the
// inquiry form for a project with no service yet). With the right key, the
// form opens with what the project already knows about the client, read here
// on the server, so their email and phone never ride in the address, where
// logs and analytics would keep them. The forms post the key beside the
// project's id, and a submit whose key is that project's is trusted there
// (keyFor). The key is derived from the project id and AUTH_SECRET; without
// the secret there's no key, the form opens empty, and every submit is
// keyless. Server-only.

import "server-only";
import { createHmac } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import { getClientFull, isRecordId, openProjectsByService } from "@/lib/clients";
import { secretMatches } from "@/lib/secret-match";

export function formKey(projectId: string): string | undefined {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret || !projectId) return undefined;
  return createHmac("sha256", secret).update(`form:${projectId}`).digest("hex").slice(0, 16);
}

export function formKeyMatches(projectId: string, key: string | undefined): boolean {
  const expected = formKey(projectId);
  // Anything but 16 hex characters is no key.
  if (!expected || !key || !/^[0-9a-f]{16}$/.test(key)) return false;
  return secretMatches(key, expected);
}

// The project a posted key is good for: the posted project's id when the key
// is that project's, else null. A key trusts only the project it was made
// for, so a wrong, empty or mangled key, or another project's, is null.
export function keyFor(projectId: string | undefined, key: string | undefined): string | null {
  if (!projectId || !isRecordId(projectId)) return null;
  return formKeyMatches(projectId, key) ? projectId : null;
}

// A keyed form link's project and key, for each of `services` the address has
// an open project of, as its client or its partner (openProjectsByService):
// what a trusted submit's bundle siblings link to. A service with no such
// project, or no key (no AUTH_SECRET), is left out. Empty when the store
// can't be read (reported at warning).
export async function keyedOpenProjects(
  email: string,
  services: readonly string[],
  route: string,
): Promise<Record<string, { project: string; key: string }>> {
  if (!services.length) return {};
  try {
    const found = await openProjectsByService(email, services);
    const links: Record<string, { project: string; key: string }> = {};
    for (const [service, project] of Object.entries(found)) {
      const key = formKey(project);
      if (key) links[service] = { project, key };
    }
    return links;
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "siblings" }, level: "warning" });
    return {};
  }
}

// What a form opens with for this project: the client's name, email, phone,
// partner, date and guest count, in the form's own field names. Empty for a
// wrong or missing key, or when the project can't be read (reported).
export async function knownDetails(
  projectId: string | undefined,
  key: string | undefined,
  route: string,
): Promise<Record<string, string>> {
  if (!projectId || !isRecordId(projectId) || !formKeyMatches(projectId, key)) return {};
  try {
    const r = await getClientFull(projectId);
    if (!r) return {};
    const known: Record<string, string | undefined> = {
      fullName: r.clientName,
      email: r.email,
      phone: r.phone,
      partnerFullName: r.partnerName,
      eventDate: r.eventDate,
      guestCount: r.guestCount != null ? String(r.guestCount) : undefined,
    };
    return Object.fromEntries(Object.entries(known).filter((e): e is [string, string] => !!e[1]?.trim()));
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "prefill" }, level: "warning" });
    return {};
  }
}
