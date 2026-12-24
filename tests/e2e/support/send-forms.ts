// Sends the public forms' alerts (src/lib/form-send.ts) to a stand-in for
// Resend, and reads the content a submit names from a Studio that doesn't
// answer. The first argument says, as JSON, each alert's posted form, whether
// it was trusted and what Resend refuses it with, if it does. Prints each
// alert's keys and how it went, the headers it was sent with, what was
// reported to Sentry, and the content with how long it took. Nothing leaves
// this computer. Run with node --import tsx.

import { registerHooks } from "node:module";
import * as Sentry from "@sentry/nextjs";

export type SendForms = {
  alerts?: { posted: { sendId?: string; message: string } & Record<string, unknown>; trusted?: boolean; refused?: string }[];
  // The service whose content is read.
  service?: string;
};

async function main() {
  // The package only Next resolves; there, it keeps a module off the client.
  registerHooks({
    resolve: (name, context, next) => next(name === "server-only" ? "next/dist/compiled/server-only/empty" : name, context),
  });
  const { alerts = [], service }: SendForms = JSON.parse(process.argv[2]);
  process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = "placeholder";
  process.env.NEXT_PUBLIC_SANITY_DATASET = "production";
  process.env.RESEND_API_KEY = "re_none";
  process.env.RESEND_BASE_URL = "http://resend.test";
  delete process.env.SUPABASE_URL;

  // A key's first send is kept: the same body again gets its id, another body
  // is refused, as Resend does.
  const kept = new Map<string, { id: string; body: string }>();
  const sent: { alert: string | null }[] = [];
  let refused: string | undefined;
  globalThis.fetch = async (_, init) => {
    const reply = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const headers = new Headers(init?.headers);
    const body = String(init?.body);
    if (refused) return reply(422, { statusCode: 422, name: "validation_error", message: refused });
    const key = headers.get("idempotency-key");
    const before = key ? kept.get(key) : undefined;
    if (before && before.body !== body) {
      return reply(409, { statusCode: 409, name: "invalid_idempotent_request", message: "Same key, another payload." });
    }
    if (before) return reply(200, { id: before.id });
    const id = `email-${sent.length + 1}`;
    if (key) kept.set(key, { id, body });
    sent.push({ alert: JSON.parse(body).headers["X-JPP-Alert"] ?? null });
    return reply(200, { id });
  };
  const reports: unknown[] = [];
  Sentry.getCurrentScope().setClient({
    captureException: (err: Error, hint: { captureContext?: { tags?: unknown } }) => {
      reports.push({ message: err.message, tags: hint.captureContext?.tags });
      return "id";
    },
  } as unknown as Sentry.NodeClient);

  const { sanityClient } = await import("../../../src/sanity/client");
  sanityClient.fetch = (() => new Promise(() => {})) as typeof sanityClient.fetch;
  const { formContent, formSendKeys, sendFormAlert } = await import("../../../src/lib/form-send");

  const results: unknown[] = [];
  for (const { posted, trusted = false, refused: why } of alerts) {
    refused = why;
    const keys = formSendKeys("inquiry", posted, trusted);
    const alert = await sendFormAlert(
      { to: "owner@example.com", replyTo: "avery@example.com", subject: "New inquiry", text: posted.message },
      { key: keys.alert, route: "inquire", contactEmail: "studio@example.com" },
    );
    results.push({ keys, alert });
  }
  const started = Date.now();
  const content = service ? await formContent(service) : undefined;
  process.stdout.write(
    JSON.stringify({
      results,
      sent,
      reports,
      ...(content ? { content: { ...content, settings: content.settings.contactEmail }, waited: Date.now() - started } : {}),
    }),
  );
}

void main();
