// Is email set up to deliver and come back? Checks the sending domain's DNS
// (SPF, DMARC), its status and DKIM records in Resend, the receiving domain's
// MX records, and the webhook that feeds project threads: it must be enabled
// and list the events the site needs (a webhook with no event list fails),
// and the check says whether it also sends email.sent, which brings each
// email's Message-ID as soon as it leaves rather than on delivery. Each
// failure prints the fix. Read-only unless --send is given.
//
//   npm run email:check
//   npm run email:check -- --send you@example.com   also send a test email and
//                                                    report what Resend did with it

import { resolveMx, resolveTxt } from "node:dns/promises";
import { Resend } from "resend";

const key = process.env.RESEND_API_KEY;
if (!key) {
  console.error("RESEND_API_KEY isn't set (put it in .env.local).");
  process.exit(1);
}
const resend = new Resend(key);
const from = process.env.RESEND_FROM || "Julian Perez <julian@julianperezphotography.com>";
const sendingDomain = (from.match(/@([^>\s]+)/)?.[1] ?? "").toLowerCase();
const inboundDomain = process.env.RESEND_INBOUND_DOMAIN?.toLowerCase();
let failures = 0;

const ok = (msg) => console.log(`  ✓ ${msg}`);
const bad = (msg, fix) => {
  failures++;
  console.log(`  ✗ ${msg}\n    → ${fix}`);
};
const check = (pass, okMsg, badMsg, fix) => (pass ? ok(okMsg) : bad(badMsg, fix));
// A recommendation: printed with its fix, never counted as a failure.
const note = (msg, fix) => console.log(`  ! ${msg}\n    → ${fix}`);
const txt = (name) => resolveTxt(name).then((r) => r.map((parts) => parts.join("")), () => []);

console.log(`Sending domain: ${sendingDomain}`);
const spf = (await txt(sendingDomain)).find((r) => r.startsWith("v=spf1"));
check(spf, `SPF: ${spf}`, "No SPF record", "Add the SPF TXT record Resend shows under Domains → your domain.");
const dmarc = (await txt(`_dmarc.${sendingDomain}`)).find((r) => r.startsWith("v=DMARC1"));
check(dmarc, `DMARC: ${dmarc}`, "No DMARC record", `Add a TXT record at _dmarc.${sendingDomain}, e.g. "v=DMARC1; p=none; rua=mailto:you@example.com".`);

const { data: domains, error: listError } = await resend.domains.list();
if (listError) {
  bad(`Resend refused the key: ${listError.message}`, "Check RESEND_API_KEY; it needs full access to read domains.");
} else {
  const sending = domains.data.find((d) => d.name === sendingDomain);
  if (!sending) {
    bad(`${sendingDomain} isn't in Resend`, "Add it in Resend → Domains and publish the records it lists.");
  } else {
    const { data: detail } = await resend.domains.get(sending.id);
    check(
      sending.status === "verified",
      `Resend: ${sendingDomain} is verified`,
      `Resend: ${sendingDomain} is ${sending.status}`,
      "Publish the DNS records Resend lists, then press Verify.",
    );
    for (const r of detail?.records ?? []) {
      if (r.status !== "verified") bad(`${r.record} record ${r.name} is ${r.status}`, `Publish: ${r.type} ${r.name} → ${r.value}`);
    }
  }

  if (!inboundDomain) {
    bad("RESEND_INBOUND_DOMAIN isn't set", "Replies won't reach project threads. See docs/configuration.md → Email relay setup.");
  } else {
    const mx = await resolveMx(inboundDomain).catch(() => []);
    check(
      mx.some((m) => /resend|amazonses|inbound/i.test(m.exchange)),
      `Receiving: ${inboundDomain} MX → ${mx.map((m) => m.exchange).join(", ")}`,
      `Receiving: ${inboundDomain} has no Resend MX record`,
      "Add the receiving domain in Resend and publish its MX records on that subdomain.",
    );
  }
}

const { data: hooks } = await resend.webhooks.list();
const hook = hooks?.data.find((h) => h.endpoint.endsWith("/api/email/webhook"));
if (!hook) {
  bad("No webhook to /api/email/webhook", "Add it in Resend → Webhooks (events: email.* including email.received).");
} else {
  // The events the site needs, and the one it recommends: email.sent and
  // email.delivered each carry the Message-ID later mail threads under, and
  // email.sent brings it as soon as an email leaves.
  const needed = ["email.delivered", "email.bounced", "email.complained", "email.received"];
  const events = Array.isArray(hook.events) ? hook.events : null;
  if (hook.status !== "enabled") bad(`Webhook ${hook.endpoint} is ${hook.status}`, "Enable it in Resend → Webhooks.");
  if (!events) {
    bad(
      `Webhook ${hook.endpoint} has no event list`,
      `Edit the webhook in Resend → Webhooks and tick its events: ${["email.sent", ...needed].join(", ")}.`,
    );
  } else {
    const missing = needed.filter((e) => !events.includes(e));
    if (hook.status === "enabled") {
      check(!missing.length, `Webhook: ${hook.endpoint}`, `Webhook is missing ${missing.join(", ")}`, "Edit the webhook's events in Resend.");
    }
    if (events.includes("email.sent")) ok("Webhook sends email.sent, so Message-IDs arrive as soon as an email leaves");
    else {
      note(
        "Webhook doesn't send email.sent (recommended)",
        "Tick email.sent in Resend → Webhooks, so each email's Message-ID arrives when it leaves, not only on delivery.",
      );
    }
  }
  if (!process.env.RESEND_WEBHOOK_SECRET) {
    bad("RESEND_WEBHOOK_SECRET isn't set here", "Copy the webhook's signing secret into .env.local and Vercel.");
  }
}

const to = process.argv[process.argv.indexOf("--send") + 1];
if (process.argv.includes("--send") && to) {
  const { data, error } = await resend.emails.send({
    from,
    to,
    subject: "Test from npm run email:check",
    text: "If you can read this, the site can send email.",
  });
  if (error) {
    bad(`Test send refused: ${error.message}`, "Fix the problems above first; a refused send names the reason.");
  } else {
    console.log(`  Sent test email ${data.id}; checking what happened…`);
    let last = "queued";
    for (let i = 0; i < 6 && ["queued", "sent"].includes(last); i++) {
      await new Promise((r) => setTimeout(r, 5000));
      last = (await resend.emails.get(data.id)).data?.last_event ?? last;
    }
    check(last === "delivered", `Test email delivered to ${to}`, `Test email is "${last}"`, "Open it in Resend → Emails for the details.");
  }
}

console.log(failures ? `\n${failures} problem(s).` : "\nEmail is set up.");
process.exit(failures ? 1 : 0);
