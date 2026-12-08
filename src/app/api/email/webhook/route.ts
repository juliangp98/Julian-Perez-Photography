// POST /api/email/webhook: Resend's events for this site. Sending events
// fill in the Message-ID of a send or an alert (email.sent included) and
// update the matching thread message, one event per recipient: an event
// about the owner's own copy changes nothing, a send with several recipients
// never loses a delivery to one recipient's failure, and a bounce, complaint
// or suppression alerts the owner once per address. Received mail is filed
// on its project's thread, and relayed or alerted from there (see
// src/lib/email/relay.ts).
//
// Signed by Resend (svix headers) with RESEND_WEBHOOK_SECRET. Without the
// secret the route refuses everything; an unsigned or tampered request is a
// 401. A processing failure answers 500 so Resend retries, and every write is
// idempotent (keyed by the message's Message-ID, Resend's ids and the address
// an event is about), so a retry never doubles a message, a note, a relay or
// an alert, and an alert Resend already took reads as sent.
//
// A received email's files are read from Resend and sent on within the
// request. The project runs on fluid compute, whose 300 s default covers
// that, so no maxDuration is set here (a value in code would override it).

export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { Resend, type WebhookEventPayload } from "resend";
import * as Sentry from "@sentry/nextjs";
import { handleWebhookEvent } from "@/lib/email/relay";
import { originOf } from "@/lib/api-route";

export async function POST(req: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) {
    Sentry.captureMessage("RESEND_WEBHOOK_SECRET is not set", {
      tags: { route: "email/webhook", stage: "config" },
    });
    return NextResponse.json({ error: "Not configured." }, { status: 500 });
  }

  const payload = await req.text();
  let event: WebhookEventPayload;
  try {
    // verify() needs no network call; the key only satisfies the constructor.
    event = new Resend(process.env.RESEND_API_KEY || "re_unused").webhooks.verify({
      payload,
      headers: {
        id: req.headers.get("svix-id") ?? "",
        timestamp: req.headers.get("svix-timestamp") ?? "",
        signature: req.headers.get("svix-signature") ?? "",
      },
      webhookSecret: secret,
    });
  } catch {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }

  try {
    await handleWebhookEvent(event, originOf(req));
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "email/webhook", stage: event.type } });
    return NextResponse.json({ error: "Couldn't process the event." }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
