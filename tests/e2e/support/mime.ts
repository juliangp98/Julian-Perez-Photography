// Raw email for the mail-filing specs: a message as Cloudflare hands it to
// the Email Worker, built line by line (CRLF), with text, HTML or attachments,
// and Cloudflare's own sender check as the Worker passes it on.

export type RawAttachment = { filename: string; contentType: string; content: string; inline?: boolean };

let seq = 0;

export function rawEmail(m: {
  from?: string;
  to: string | string[];
  cc?: string[];
  subject?: string;
  text?: string;
  html?: string;
  // A Message-ID of its own unless given; null leaves it out.
  messageId?: string | null;
  inReplyTo?: string;
  references?: string;
  date?: string;
  headers?: Record<string, string>;
  attachments?: RawAttachment[];
}): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(m.headers ?? {})) lines.push(`${k}: ${v}`);
  if (m.from !== undefined) lines.push(`From: ${m.from}`);
  lines.push(`To: ${[m.to].flat().join(", ")}`);
  if (m.cc?.length) lines.push(`Cc: ${m.cc.join(", ")}`);
  lines.push(`Subject: ${m.subject ?? "Hello"}`);
  lines.push(`Date: ${m.date ?? new Date().toUTCString()}`);
  const id = m.messageId === undefined ? `<e2e-${Date.now()}-${++seq}@mail.example.test>` : m.messageId;
  if (id) lines.push(`Message-ID: ${id}`);
  if (m.inReplyTo) lines.push(`In-Reply-To: ${m.inReplyTo}`);
  if (m.references) lines.push(`References: ${m.references}`);
  lines.push("MIME-Version: 1.0");

  const body = m.html !== undefined && m.text === undefined ? m.html : (m.text ?? "");
  const bodyType = m.html !== undefined && m.text === undefined ? "text/html" : "text/plain";
  if (!m.attachments?.length) {
    lines.push(`Content-Type: ${bodyType}; charset=utf-8`, "Content-Transfer-Encoding: 8bit", "", body);
    return lines.join("\r\n");
  }
  const boundary = `e2e-boundary-${++seq}`;
  lines.push(`Content-Type: multipart/mixed; boundary="${boundary}"`, "");
  lines.push(`--${boundary}`, `Content-Type: ${bodyType}; charset=utf-8`, "Content-Transfer-Encoding: 8bit", "", body);
  for (const a of m.attachments) {
    lines.push(
      `--${boundary}`,
      `Content-Type: ${a.contentType}; name="${a.filename}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: ${a.inline ? "inline" : "attachment"}; filename="${a.filename}"`,
      ...(a.inline ? ["Content-ID: <logo@e2e>"] : []),
      "",
      Buffer.from(a.content).toString("base64"),
    );
  }
  lines.push(`--${boundary}--`, "");
  return lines.join("\r\n");
}

// Cloudflare's Authentication-Results for mail from `domain`, as the Worker
// passes it on in X-Auth-Results.
export function cloudflareAuth(
  domain: string,
  r: { dmarc?: string; dkim?: string; spf?: string } = {},
): string {
  const { dmarc = "pass", dkim = "pass", spf = "pass" } = r;
  return `mx.cloudflare.net; dkim=${dkim} header.d=${domain} header.s=s1; spf=${spf} smtp.mailfrom=bounce@${domain}; dmarc=${dmarc} header.from=${domain}`;
}
