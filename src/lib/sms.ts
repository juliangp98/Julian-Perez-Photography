// Transactional SMS through Twilio's Messages API (a plain fetch; the SDK isn't
// needed for one endpoint). SMS is additive to email: callers wrap it in
// try/catch and never fail the user-facing request on it.
//
// Texts go to US and Canadian numbers only (textableNumber); any other number
// is skipped, so nothing a visitor reads promises a text. Without credentials
// none is sent, nor outside a production deploy unless TWILIO_BASE_URL points
// at a stand-in, so a preview or local build never texts a real client. The
// logs say that a text wasn't sent, never to whom or what it said.

import { TransientError, withRetry } from "@/lib/retry";
import { settleOrThrow } from "@/lib/settle-within";

// How long one text may take in all, its retries included, since a form's
// visitor waits for it.
export const SMS_WAIT_MS = 8_000;

export async function sendSms(to: string, body: string): Promise<void> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_PHONE_FROM;
  const baseUrl = process.env.TWILIO_BASE_URL;
  const productionDeploy = process.env.VERCEL_ENV
    ? process.env.VERCEL_ENV === "production"
    : process.env.NODE_ENV === "production";

  if (!sid || !token || !from || (!productionDeploy && !baseUrl)) {
    console.log("[sms] A text wasn't sent: texts aren't set up in this environment.");
    return;
  }

  const number = textableNumber(to);
  if (!number) {
    console.warn("[sms] A text wasn't sent: the number isn't a US or Canadian one.");
    return;
  }

  // 320 characters fits two GSM-7 segments, so a template change can't
  // silently turn one text into a five-segment message.
  const form = new URLSearchParams({ To: number, From: from, Body: body.slice(0, 320) });
  // One limit over every try. A try has none of its own: a text Twilio took
  // too long to answer for may have gone, and a second would be a duplicate.
  const controller = new AbortController();
  const send = withRetry(async () => {
    const res = await fetch(
      `${baseUrl || "https://api.twilio.com"}/2010-04-01/Accounts/${sid}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form,
        signal: controller.signal,
      },
    );
    if (res.ok) return;
    // Twilio's own words can repeat the number, so only its error code is kept.
    const code = ((await res.json().catch(() => null)) as { code?: unknown } | null)?.code;
    const detail = `Twilio ${res.status}${typeof code === "number" ? ` (code ${code})` : ""}`;
    if (res.status === 429 || res.status >= 500) throw new TransientError(detail);
    throw new Error(detail);
  });
  await settleOrThrow(send, SMS_WAIT_MS, () => controller.abort());
}

// Area codes under +1 that belong to other countries. The US territories'
// (Puerto Rico, Guam, the US Virgin Islands and so on) are US numbers.
const OTHER_COUNTRIES = new Set([
  "242", "246", "264", "268", "284", "345", "441", "473", "649", "658", "664", "721", "758", "767", "784", "809", "829",
  "849", "868", "869", "876",
]);

// A US or Canadian number as Twilio takes it (E.164), or null for any other.
// Neither an area code nor the three digits after it start with 0 or 1, which
// is how ten digits of another country's number are told apart.
//
//   "(703) 555-1234"   → "+17035551234"
//   "+1 703 555 1234"  → "+17035551234"
//   "17035551234"      → "+17035551234"
//   "555-1234"         → null (no area code)
//   "+44 20 7946 0958" → null
//   "(876) 555-1234"   → null (Jamaica)
export function textableNumber(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  const abroad = raw.trim().startsWith("+") && !digits.startsWith("1");
  const local = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (abroad || !/^[2-9]\d{2}[2-9]\d{6}$/.test(local) || OTHER_COUNTRIES.has(local.slice(0, 3))) return null;
  return `+1${local}`;
}
