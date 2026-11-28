// POST /api/email/direct: mail to julian@, handed over by the Cloudflare Email
// Worker (workers/mail-filing) once it has forwarded it to Julian's Gmail. The
// raw message comes as the body, with the Worker's shared secret as a bearer
// and Cloudflare's own sender check in X-Auth-Results; the only one trusted,
// since the message's own headers are the sender's to write. Filing is in
// src/lib/email/direct.ts. A plain handler rather than defineRoute(), since the
// body isn't JSON. The Worker tries once more after a 5xx (a store failure, or
// filing not set up yet) and takes any other answer as final.

export const runtime = "nodejs";

import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { isClientsStoreConfigured } from "@/lib/clients";
import { bearerMatches } from "@/lib/secret-match";
import { DIRECT_MAX_BYTES, mailFilingEnabled } from "@/lib/email/inbound";
import { fileDirectMail, readDirectMail } from "@/lib/email/direct";

const ROUTE = "email/direct";

export async function POST(req: Request) {
  if (!mailFilingEnabled()) {
    Sentry.captureMessage("MAIL_FILING_SECRET is not set", { tags: { route: ROUTE, stage: "config" } });
    return NextResponse.json({ error: "Not configured." }, { status: 503 });
  }
  if (!bearerMatches(req, process.env.MAIL_FILING_SECRET?.trim())) {
    if (/^Bearer\s/.test(req.headers.get("authorization") ?? "")) {
      Sentry.captureMessage("A mail filing request had the wrong secret", {
        level: "warning",
        tags: { route: ROUTE, stage: "auth" },
      });
    }
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (Number(req.headers.get("content-length") ?? 0) > DIRECT_MAX_BYTES) {
    return NextResponse.json({ error: "Too large." }, { status: 413 });
  }
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength > DIRECT_MAX_BYTES) return NextResponse.json({ error: "Too large." }, { status: 413 });
  if (!bytes.byteLength) return NextResponse.json({ error: "No message." }, { status: 400 });
  if (!isClientsStoreConfigured()) return NextResponse.json({ ok: true, filed: false, reason: "store-unconfigured" });

  let mail;
  try {
    mail = await readDirectMail(bytes, {
      authResults: req.headers.get("x-auth-results"),
      envelopeTo: req.headers.get("x-envelope-to"),
      truncated: req.headers.get("x-mail-truncated") === "1",
    });
  } catch (err) {
    Sentry.captureException(err, { tags: { route: ROUTE, stage: "parse" }, level: "warning" });
    return NextResponse.json({ error: "Couldn't read the message." }, { status: 400 });
  }

  try {
    return NextResponse.json({ ok: true, ...(await fileDirectMail(mail)) });
  } catch (err) {
    // The Worker tries once more; every write is idempotent.
    Sentry.captureException(err, { tags: { route: ROUTE, stage: "file" } });
    return NextResponse.json({ error: "Couldn't file it." }, { status: 500 });
  }
}
