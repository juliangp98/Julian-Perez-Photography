// Runs the real Sentry SDK the way the Node server sets it up, and prints
// what it would have sent. A local server takes one request with a private
// value in each place a request has, calls another address the same way,
// reports an error and the same message for two projects, and answers. Nothing leaves this computer:
// the transport only keeps what it's given.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as Sentry from "@sentry/nextjs";
import { keepRepeats, sharedOptions } from "../../../sentry.shared";

type Envelope = [unknown, [{ type?: string }, unknown][]];

// Built as it runs: Sentry sends the lines of code around an error, and a
// value written out in them would look like a leak.
const secret = (where: string) => `secret-${where}`;
const secrets = ["query", "header", "cookie", "body", "outgoing", "local"].map(secret);
const sent: { type: string; text: string }[] = [];

Sentry.init({
  ...sharedOptions,
  integrations: keepRepeats,
  dsn: "https://key@sentry.invalid/1",
  tracesSampleRate: 1,
  transport: () => ({
    send: async ([, items]: Envelope) => {
      for (const item of items) sent.push({ type: String(item[0].type), text: JSON.stringify(item) });
      return {};
    },
    flush: async () => true,
  }),
});

const server = createServer(async (req, res) => {
  if (req.url?.startsWith("/other")) return void res.end("ok");
  for await (const chunk of req) void chunk;
  const local = secret("local");
  await Sentry.startSpan({ name: "request", op: "http.server", attributes: { "http.target": req.url } }, async () => {
    await fetch(`${origin()}/other?email=${secret("outgoing")}#${secret("outgoing")}`).then((r) => r.text());
    try {
      if (local) throw new Error("It failed.");
    } catch (err) {
      Sentry.captureException(err);
    }
    for (const project of ["first", "second"]) {
      Sentry.captureMessage("Something to look at.", { tags: { project } });
    }
  });
  res.end("ok");
});

function origin(): string {
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function main() {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await Sentry.startSpan({ name: "visit" }, () =>
    fetch(`${origin()}/page?token=${secret("query")}`, {
      method: "POST",
      headers: { "x-note": secret("header"), cookie: `session=${secret("cookie")}`, "content-type": "text/plain" },
      body: secret("body"),
    }).then((r) => r.text()),
  );
  await Sentry.flush(2000);
  server.close();
  process.stdout.write(JSON.stringify({ sent, secrets }), () => process.exit(0));
}

void main();
