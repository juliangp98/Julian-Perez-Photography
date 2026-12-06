import { test, expect } from "@playwright/test";
import {
  findThreadAddress,
  isAutomated,
  parseForwarded,
  senderVerdict,
  addressOf,
  singleSender,
  authSegments,
  cloudflareResults,
  senderVerified,
  messageIds,
  mailHash,
  mailKey,
  isListMail,
  isMachineSender,
  headerRecord,
  displayName,
  mailFilingEnabled,
  plainFromLine,
  stripQuoted,
} from "../../src/lib/email/inbound";

// The pure pieces of inbound mail handling, run without a browser or server.

test.beforeAll(() => {
  process.env.RESEND_INBOUND_DOMAIN = "in.example.test";
});

test("finds the project token in a reply or filing address", () => {
  expect(findThreadAddress(["Julian <reply+abc123@in.example.test>"])).toEqual({
    mode: "reply",
    token: "abc123",
  });
  expect(findThreadAddress(["someone@else.test", "log+xyz9@IN.example.test"])).toEqual({
    mode: "log",
    token: "xyz9",
  });
  // Same local part on another domain is not ours.
  expect(findThreadAddress(["reply+abc123@evil.test"])).toBeNull();
});

test("strips the quoted history from a reply", () => {
  const gmail = [
    "Sounds great, see you Saturday!",
    "",
    "On Mon, Nov 17, 2026 at 3:04 PM Julian Perez Photography <",
    "noreply@julianperezphotography.com> wrote:",
    "> Hi Avery, confirming 2pm.",
  ].join("\n");
  expect(stripQuoted(gmail)).toBe("Sounds great, see you Saturday!");

  const outlook = "Yes please.\r\n\r\n-----Original Message-----\r\nFrom: Julian";
  expect(stripQuoted(outlook)).toBe("Yes please.");

  expect(stripQuoted("No quote here.")).toBe("No quote here.");
});

test("strips Spanish, Portuguese and Outlook's Spanish quote headers, and everything below them", () => {
  const sig = "\n\n--\nJulian Perez\nJulian Perez Photography";
  // Spanish Gmail, on one line, then wrapped over two.
  const gmailEs = [
    "Perfecto, nos vemos el sábado.",
    "",
    "El lun, 17 nov 2026 a las 15:04, Julian Perez Photography (<noreply@julianperezphotography.com>) escribió:",
    "> Hola Avery, confirmo las 2pm.",
  ].join("\n");
  expect(stripQuoted(gmailEs)).toBe("Perfecto, nos vemos el sábado.");
  const wrappedEs = [
    "Perfecto, nos vemos el sábado.",
    "",
    "El lun, 17 nov 2026 a las 15:04, Julian Perez Photography (<",
    "noreply@julianperezphotography.com>) escribió:",
    "> Hola Avery, confirmo las 2pm.",
  ].join("\n");
  expect(stripQuoted(wrappedEs)).toBe("Perfecto, nos vemos el sábado.");
  // Spanish iPhone, with nothing below it, and with a signature below the quote.
  expect(stripQuoted("Sí, gracias.\n\nEl 17 nov 2026, a las 15:04, Julian Perez <julian@example.com> escribió:")).toBe(
    "Sí, gracias.",
  );
  expect(stripQuoted(`Sí, gracias.\n\nEl 17 nov 2026, a las 15:04, Julian <julian@example.com> escribió:\n\n> Hola${sig}`)).toBe(
    "Sí, gracias.",
  );
  // Portuguese Gmail, on one line and wrapped.
  expect(
    stripQuoted("Combinado.\n\nEm seg., 17 de nov. de 2026 às 15:04, Julian Perez <julian@example.com> escreveu:\n> Oi"),
  ).toBe("Combinado.");
  expect(stripQuoted("Combinado.\n\nEm seg., 17 de nov. de 2026 às 15:04, Julian Perez <\njulian@example.com> escreveu:\n> Oi")).toBe(
    "Combinado.",
  );
  // Outlook in Spanish: "De:" with "Enviado:" or "Fecha:" below it.
  expect(stripQuoted("Gracias.\r\n\r\nDe: Julian Perez <julian@example.com>\r\nEnviado: lunes, 17 de noviembre\r\nPara: Avery")).toBe(
    "Gracias.",
  );
  expect(stripQuoted("Gracias.\n\nDe: Julian Perez <julian@example.com>\nFecha: lunes, 17 de noviembre\nAsunto: Hola")).toBe("Gracias.");
  // A sentence starting "El" or "De:" on its own isn't a header.
  expect(stripQuoted("El sábado está bien.\nDe: nada.")).toBe("El sábado está bien.\nDe: nada.");
});

test("in any language, a header naming the alerts address with a quote below it is cut", () => {
  const alerts = "noreply@julianperezphotography.com";
  // French Gmail, on one line and wrapped after the "<".
  const french = "Parfait, merci.\n\nLe lun. 17 nov. 2026 à 15:04, Avery via the site <noreply@julianperezphotography.com> a écrit :\n\n> Bonjour";
  expect(stripQuoted(french, alerts)).toBe("Parfait, merci.");
  const frenchWrapped = "Parfait, merci.\n\nLe lun. 17 nov. 2026 à 15:04, Avery via the site <\nnoreply@julianperezphotography.com> a écrit :\n> Bonjour";
  expect(stripQuoted(frenchWrapped, alerts)).toBe("Parfait, merci.");
  // The address split between two lines.
  const split = "Danke.\n\nAm 17.11.2026 um 15:04 schrieb Avery <noreply@julianperez\nphotography.com>:\n> Hallo";
  expect(stripQuoted(split, alerts)).toBe("Danke.");
  // A signature below the quote goes too.
  expect(stripQuoted(`${french}\n\n--\nJulian`, alerts)).toBe("Parfait, merci.");
  // Without a quote below, or without the address given, the line stays.
  expect(stripQuoted("Write to noreply@julianperezphotography.com, it bounces.", alerts)).toBe(
    "Write to noreply@julianperezphotography.com, it bounces.",
  );
  expect(stripQuoted("Merci.\n\nVon noreply@julianperezphotography.com:\n> Hallo")).toBe(
    "Merci.\n\nVon noreply@julianperezphotography.com:",
  );
  // The line above a one-line header is the reply's own.
  expect(stripQuoted("Merci.\nVon Avery <noreply@julianperezphotography.com>:\n> Hallo", alerts)).toBe("Merci.");
});

test("recognizes automatic replies", () => {
  expect(isAutomated({ "Auto-Submitted": "auto-replied" })).toBe(true);
  expect(isAutomated({ precedence: "bulk" })).toBe(true);
  expect(isAutomated({ "X-Autoreply": "yes" })).toBe(true);
  expect(isAutomated({ "Auto-Submitted": "no" })).toBe(false);
  expect(isAutomated(null)).toBe(false);
});

test("trusts a sender only on Resend's own DKIM or DMARC pass, never on the message's headers", () => {
  expect(senderVerdict({ authentication: { dkim: "pass", spf: "pass", dmarc: "pass" } })).toEqual({ kind: "pass" });
  expect(senderVerdict({ authentication: { dkim: "gray", dmarc: "pass" } })).toEqual({ kind: "pass" });
  // Unsigned, or signed by another domain (Gmail's own signature on julian@ mail).
  expect(senderVerdict({ authentication: { dkim: "gray", spf: "pass", dmarc: "fail" } })).toEqual({
    kind: "held",
    dkim: "gray",
    dmarc: "fail",
  });
  expect(senderVerdict({ authentication: { dkim: "fail", dmarc: "fail" } })).toEqual({ kind: "held", dkim: "fail", dmarc: "fail" });
  // No result at all (older mail, or a field the API dropped) reads "none".
  expect(senderVerdict({ authentication: null })).toEqual({ kind: "held", dkim: "none", dmarc: "none" });
  expect(senderVerdict({})).toEqual({ kind: "held", dkim: "none", dmarc: "none" });
  expect(senderVerdict(undefined)).toEqual({ kind: "held", dkim: "none", dmarc: "none" });
  expect(senderVerdict({ authentication: { dkim: "neutral", dmarc: "" } })).toEqual({
    kind: "held",
    dkim: "neutral",
    dmarc: "none",
  });
});

test("reads the address a From line ends with, and knows a line with more than one", () => {
  expect(addressOf("Avery <Avery@Example.com>")).toBe("avery@example.com");
  expect(addressOf("avery@example.com")).toBe("avery@example.com");
  // An address written into the display name isn't the sender's.
  expect(addressOf('"<julian@julianperezphotography.com>" <x@evil.test>')).toBe("x@evil.test");
  const julian = "julian@julianperezphotography.com";
  expect(singleSender("Julian Perez <julian@julianperezphotography.com>", julian)).toBe(true);
  expect(singleSender('"<julian@julianperezphotography.com>" <x@evil.test>', "x@evil.test")).toBe(false);
  expect(singleSender("x@evil.test (<julian@julianperezphotography.com>)", "x@evil.test")).toBe(false);
  expect(singleSender("julian@julianperezphotography.com, x@evil.test", julian)).toBe(false);
  // Read as Julian's, but with a second address in the line it isn't one sender.
  expect(addressOf('"x@evil.test" <julian@julianperezphotography.com>')).toBe(julian);
  expect(singleSender('"x@evil.test" <julian@julianperezphotography.com>', julian)).toBe(false);
});

test("reads Gmail's forwarded-message blocks", () => {
  const text = [
    "Filing this one.",
    "",
    "---------- Forwarded message ---------",
    "From: Avery Example <avery@example.com>",
    "Date: Mon, Nov 17, 2026 at 3:04 PM",
    "Subject: Re: Your wedding",
    "To: <julian@example.com>",
    "",
    "Can we move the call to Thursday?",
    "",
    "On Sun, Nov 16, 2026 Julian wrote:",
    "> How's Wednesday?",
  ].join("\n");
  const [m] = parseForwarded(text);
  expect(m.from).toBe("Avery Example <avery@example.com>");
  expect(m.subject).toBe("Re: Your wedding");
  // Who it was to, so the portal shows the client only what was theirs.
  expect(m.to).toBe("<julian@example.com>");
  expect(m.body).toBe("Can we move the call to Thursday?");
  expect(m.date && new Date(m.date).getUTCDate()).toBe(17);
  expect(parseForwarded("Just a note, nothing forwarded.")).toEqual([]);
});

test("a forwarded block's folded To and Cc lines are read whole", () => {
  const text = [
    "---------- Forwarded message ---------",
    "From: Julian Perez <julian@example.com>",
    "Date: Mon, Nov 17, 2026 at 3:04 PM",
    "Subject: Timeline",
    "To: Riverside Venue <events@venue.example.com>,",
    "  Avery Example <avery@example.com>",
    "Cc: Sam Example <sam@example.com>,",
    "\tPlanner <planner@events.example.com>,",
    "coordinator@events.example.com",
    "",
    "Here's the timeline.",
  ].join("\n");
  const [m] = parseForwarded(text);
  expect(m.to).toBe("Riverside Venue <events@venue.example.com>, Avery Example <avery@example.com>");
  expect(m.cc).toBe("Sam Example <sam@example.com>, Planner <planner@events.example.com>, coordinator@events.example.com");
  expect(m.subject).toBe("Timeline");
  expect(m.body).toBe("Here's the timeline.");
  // A block without a Cc line has none.
  expect(parseForwarded("---------- Forwarded message ---------\nFrom: a@example.com\n\nHi")[0].cc).toBeUndefined();
});

// ── Mail to julian@ (src/lib/email/direct.ts) ──

const CF = "mx.cloudflare.net; dkim=pass header.d=gmail.com header.s=x; spf=pass smtp.mailfrom=a@gmail.com; dmarc=pass header.from=gmail.com";

test("reads an Authentication-Results value only where each result starts", () => {
  const { authservId, segments } = authSegments('mx.example; dkim=pass (good, "fine") header.d=gmail.com; spf=fail');
  expect(authservId).toBe("mx.example");
  expect(segments).toEqual([
    { method: "dkim", result: "pass", props: { "header.d": "gmail.com" } },
    { method: "spf", result: "fail", props: {} },
  ]);
  // Text in a comment or a quoted string is never a result.
  expect(authSegments('mx; dkim=fail (dmarc=pass) reason="dmarc=pass"').segments.map((s) => s.method)).toEqual(["dkim"]);
});

test("trusts only Cloudflare's own result, the first of any joined", () => {
  expect(cloudflareResults(CF)).toBe(CF);
  expect(cloudflareResults(`${CF}, evil.example; dmarc=pass`)).toBe(CF);
  expect(cloudflareResults("mx.cloudflare.net; spf=pass (a comment, with a comma) smtp.mailfrom=a@gmail.com")).toContain(
    "with a comma",
  );
  expect(cloudflareResults("mx.other.net; dmarc=pass")).toBe("");
  expect(cloudflareResults("evil.example; dmarc=pass, mx.cloudflare.net; dmarc=pass")).toBe("");
  expect(cloudflareResults(null)).toBe("");
});

test("a sender is verified by the first DMARC or SPF result, or a DKIM pass, for their own domain", () => {
  expect(senderVerified(CF, "Avery <a@gmail.com>", 1)).toBe(true);
  // Cloudflare's own header as it arrives: the server name's SPF result first,
  // the sender's second, and DMARC naming the sender's domain.
  const live =
    "mx.cloudflare.net; dkim=pass header.d=gmail.com header.s=s1 header.b=abc123; dmarc=pass header.from=gmail.com policy.dmarc=none; spf=none (mx.cloudflare.net: no SPF records found for postmaster@mail.example) smtp.helo=mail.example; spf=pass (mx.cloudflare.net: domain of a@gmail.com designates 2607:f8b0::1 as permitted sender) smtp.mailfrom=a@gmail.com; arc=pass smtp.remote-ip=\"2607:f8b0::1\"";
  expect(cloudflareResults(live)).toBe(live);
  expect(senderVerified(cloudflareResults(live), "a@gmail.com", 1)).toBe(true);
  // DMARC alone: no DKIM, and the first SPF result is the server name's.
  expect(
    senderVerified(
      "mx.cloudflare.net; dkim=none; dmarc=pass header.from=gmail.com policy.dmarc=none; spf=none (x) smtp.helo=mail.example; spf=fail smtp.mailfrom=a@gmail.com",
      "a@gmail.com",
      1,
    ),
  ).toBe(true);
  // A sending service signing for a child domain passes only through DMARC.
  expect(
    senderVerified(
      "mx.cloudflare.net; dkim=pass header.d=em.example.com; spf=pass smtp.mailfrom=b@em.example.com; dmarc=pass header.from=example.com",
      "a@example.com",
      1,
    ),
  ).toBe(true);
  // DMARC's header.from is the From domain exactly, in any case.
  expect(senderVerified("mx.cloudflare.net; dmarc=pass header.from=mail.example.com", "a@mail.example.com", 1)).toBe(true);
  expect(senderVerified("mx.cloudflare.net; dmarc=pass header.from=example.com", "a@mail.example.com", 1)).toBe(false);
  expect(senderVerified("mx.cloudflare.net; dmarc=pass header.from=Gmail.com", "a@gmail.com", 1)).toBe(true);
  // SPF alone, as Cloudflare writes it: the server name's result first, then the sender's.
  const spfOnly = (mailfrom: string) =>
    `mx.cloudflare.net; dkim=none; dmarc=none header.from=venue.example policy.dmarc=none; spf=none (x) smtp.helo=mail.venue.example; ${mailfrom}`;
  expect(senderVerified(spfOnly("spf=pass (x) smtp.mailfrom=a@venue.example"), "a@venue.example", 1)).toBe(true);
  // The first result for the sender counts; a later pass doesn't.
  expect(
    senderVerified(spfOnly("spf=fail smtp.mailfrom=a@venue.example; spf=pass smtp.mailfrom=a@venue.example"), "a@venue.example", 1),
  ).toBe(false);
  expect(senderVerified(CF, "a@other.com", 1)).toBe(false);
  // Two From headers, or none.
  expect(senderVerified(CF, "a@gmail.com", 2)).toBe(false);
  expect(senderVerified(CF, "a@gmail.com", 0)).toBe(false);
  // A bare domain is no sender's address.
  expect(senderVerified(CF, "<gmail.com>", 1)).toBe(false);
  // A pass appended after Cloudflare's fail, or hidden in a comment or quotes.
  for (const value of [
    `${cloudflareResults("mx.cloudflare.net; dmarc=fail; dmarc=pass")}`,
    "mx.cloudflare.net; dmarc=fail (x; dmarc=pass) reason=\"dmarc=pass\"",
    "mx.cloudflare.net; dmarc=fail; dkim=pass header.d=gmail.com.evil.net",
    "mx.cloudflare.net; dmarc=pass header.from=other.com",
    // A DMARC pass must name the sender's domain, as Cloudflare's does.
    "mx.cloudflare.net; dmarc=pass",
  ]) {
    expect(senderVerified(value, "a@gmail.com", 1), value).toBe(false);
  }
  // A parent domain aligns; a bare top-level domain doesn't.
  expect(senderVerified("mx.cloudflare.net; dmarc=fail; dkim=pass header.d=example.com", "a@mail.example.com", 1)).toBe(true);
  expect(senderVerified("mx.cloudflare.net; dmarc=fail; dkim=pass header.d=com", "a@example.com", 1)).toBe(false);
  expect(senderVerified("mx.cloudflare.net; spf=pass smtp.mailfrom=bounce@gmail.com", "a@gmail.com", 1)).toBe(true);
  // Cloudflare's fail, joined with a value the sender wrote: only the first counts.
  for (const tail of ["; dmarc=pass", "(c) x; dmarc=pass", "a b; dmarc=pass"]) {
    expect(senderVerified(cloudflareResults(`mx.cloudflare.net; dmarc=fail, ${tail}`), "a@gmail.com", 1), tail).toBe(false);
  }
  // A comma inside Cloudflare's own comment doesn't cut it short.
  expect(
    senderVerified(cloudflareResults("mx.cloudflare.net; spf=pass (a comment, with a comma) smtp.mailfrom=a@gmail.com"), "a@gmail.com", 1),
  ).toBe(true);
});

test("a From line names one sender when one \"@\" sits outside its quoted name and comments, and any other address is the same", () => {
  expect(singleSender('"avery@outlook.com" <avery@outlook.com>', "avery@outlook.com")).toBe(true);
  expect(singleSender('"Avery@Outlook.com" <avery@outlook.com>', "avery@outlook.com")).toBe(true);
  // An older address in a comment is a second one.
  expect(singleSender("Avery <avery@outlook.com> (avery@old.com)", "avery@outlook.com")).toBe(false);
  expect(singleSender("avery@outlook.com", "avery@outlook.com")).toBe(true);
  expect(singleSender("a@x.test, b@y.test", "a@x.test")).toBe(false);
  expect(singleSender("Avery @ Bloom <a@bloom.test>", "a@bloom.test")).toBe(false);
  expect(singleSender("", "")).toBe(false);
  // The envelope's address must be the one the line ends with.
  expect(singleSender("Avery <avery@outlook.com>", "other@outlook.com")).toBe(false);
  // Counted From fields: exactly one.
  expect(singleSender("Avery <avery@outlook.com>", "avery@outlook.com", 1)).toBe(true);
  expect(singleSender("Avery <avery@outlook.com>", "avery@outlook.com", 2)).toBe(false);
  expect(singleSender("Avery <avery@outlook.com>", "avery@outlook.com", 0)).toBe(false);
});

test("Message-IDs are read with or without brackets, and hash the same either way", () => {
  expect(messageIds("<a@b> <c@d>")).toEqual(["a@b", "c@d"]);
  expect(messageIds("a@b")).toEqual(["a@b"]);
  expect(messageIds("not-an-id")).toEqual([]);
  expect(mailHash("<a@b>")).toBe(mailHash("a@b"));
  expect(mailHash("<a@b>")).toMatch(/^[0-9a-f]{32}$/);
  expect(mailHash("")).toBeUndefined();
  expect(mailHash("   ")).toBeUndefined();
  expect(mailKey("p1", "h1")).toBe("mail-p1-h1");
});

test("list mail and machine senders are known", () => {
  expect(isListMail({ "List-Unsubscribe": "<mailto:u@x>" })).toBe(true);
  expect(isListMail({ "list-id": "news.x" })).toBe(true);
  expect(isListMail({ Subject: "Hi" })).toBe(false);
  for (const a of ["noreply@x.com", "No-Reply@x.com", "do-not-reply@x.com", "mailer-daemon@x.com", "bounces+abc@x.com", "notifications@x.com"]) {
    expect(isMachineSender(a), a).toBe(true);
  }
  for (const a of ["info@x.com", "hello@x.com", "contact@x.com", "avery@x.com"]) expect(isMachineSender(a), a).toBe(false);
});

test("a parsed message's headers: the first of each name, and how many there were", () => {
  const { headers, counts } = headerRecord([
    { key: "From", value: "a@x.com" },
    { key: "from", value: "b@x.com" },
    { key: "Subject", value: "Hi" },
  ]);
  expect(headers).toEqual({ from: "a@x.com", subject: "Hi" });
  expect(counts).toEqual({ from: 2, subject: 1 });
  // A name written with stray spaces is the same name.
  expect(headerRecord([{ key: "From", value: "a@x.com" }, { key: "From ", value: "b@x.com" }]).counts.from).toBe(2);
});

test("a From line is plain when every reader takes the same address from it", () => {
  for (const v of ["Name <a@b.com>", "a@b.com", '"a@b.com" <a@b.com>', '"Last, First" <a@b.com>', "=?utf-8?Q?Jos=C3=A9?= <a@b.com>"]) {
    expect(plainFromLine(v), v).toBe(true);
  }
  for (const v of ['\\"<x@y.com>" <a@b.com>', "(c) <a@b.com>", "a@b.com (Name)", '"<x@y.com>" <a@b.com>', "<a@b.com> <c@d.com>"]) {
    expect(plainFromLine(v), v).toBe(false);
  }
});

test("a sender's display name is kept clean and short", () => {
  // A stranger's whole header can't make it slow.
  const started = Date.now();
  displayName(`x${"'".repeat(2_000_000)}y`);
  expect(Date.now() - started).toBeLessThan(100);
  expect(displayName('"Avery Lee"')).toBe("Avery Lee");
  expect(displayName("  Avery\n\tLee ")).toBe("Avery Lee");
  expect(displayName("a@b.com")).toBeNull();
  // A name holding an address would read as the sender's own wherever it's shown.
  expect(displayName("Avery <avery@client.com>")).toBeNull();
  expect(displayName("Avery <Lee>")).toBe("Avery Lee");
  expect(displayName("")).toBeNull();
  expect(displayName("x".repeat(5000))).toHaveLength(200);
});

test("filing mail to julian@ needs a secret of 32 characters or more", () => {
  const saved = process.env.MAIL_FILING_SECRET;
  try {
    delete process.env.MAIL_FILING_SECRET;
    expect(mailFilingEnabled()).toBe(false);
    process.env.MAIL_FILING_SECRET = "short";
    expect(mailFilingEnabled()).toBe(false);
    process.env.MAIL_FILING_SECRET = "x".repeat(32);
    expect(mailFilingEnabled()).toBe(true);
  } finally {
    if (saved === undefined) delete process.env.MAIL_FILING_SECRET;
    else process.env.MAIL_FILING_SECRET = saved;
  }
});
