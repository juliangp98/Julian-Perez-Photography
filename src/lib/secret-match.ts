// Comparing a secret someone presents with the one the site holds, without
// the time taken giving away how much of it matched: both are hashed to the
// same length first, then compared in constant time. The one place the site
// does this (the cron's bearer, the form-link key, the mail-filing Worker's
// bearer). Server-only.

import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";

export function secretMatches(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

// `Authorization: Bearer <secret>`.
export function bearerMatches(req: Request, secret: string | null | undefined): boolean {
  const m = (req.headers.get("authorization") ?? "").match(/^Bearer\s+(\S+)\s*$/);
  return !!m && secretMatches(m[1], secret);
}
