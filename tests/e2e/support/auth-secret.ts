import { createHmac } from "node:crypto";

// The portal's token secret for the suite's app server (playwright.config.ts),
// so a spec can sign a token the server accepts, such as an expired sign-in
// link. Never a real secret.
export const AUTH_SECRET = "e2e-test-secret-not-for-production-0123456789abcdef";

// The key on a project's form links, as the server derives it from that
// secret (formKey in src/lib/form-key.ts, which is server-only).
export const formKeyFor = (projectId: string) =>
  createHmac("sha256", AUTH_SECRET).update(`form:${projectId}`).digest("hex").slice(0, 16);
