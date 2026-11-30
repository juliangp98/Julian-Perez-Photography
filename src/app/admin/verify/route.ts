// GET /admin/verify?token=… — admin magic-link landing. Verifies the token
// (which re-checks the ADMIN_EMAIL allowlist), sets the admin session cookie,
// and redirects to the studio page the link was asked for from, else the
// board. Failures return to the admin login.

export const runtime = "nodejs";

import { NextResponse, type NextRequest } from "next/server";
import { expiredMagicReturnPath, verifyAdminMagicToken } from "@/lib/auth";
import { setAdminSessionCookie } from "@/lib/auth-cookies";
import * as Sentry from "@sentry/nextjs";

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token");
  const loginUrl = new URL("/admin", req.nextUrl.origin);

  if (!token) {
    loginUrl.searchParams.set("error", "missing-link");
    return NextResponse.redirect(loginUrl);
  }

  try {
    const claims = await verifyAdminMagicToken(token);
    if (!claims) {
      loginUrl.searchParams.set("error", "invalid-link");
      // A link that only ran out keeps its page for the fresh one.
      const from = await expiredMagicReturnPath(token, "admin-magic");
      if (from) loginUrl.searchParams.set("from", from);
      return NextResponse.redirect(loginUrl);
    }
    await setAdminSessionCookie(claims.email);
    return NextResponse.redirect(new URL(claims.next ?? "/admin/projects", req.nextUrl.origin));
  } catch (err) {
    console.error("[admin] verify error:", err);
    Sentry.captureException(err, { tags: { route: "admin-verify" } });
    loginUrl.searchParams.set("error", "invalid-link");
    return NextResponse.redirect(loginUrl);
  }
}
