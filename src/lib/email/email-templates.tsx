// Branded React Email templates for inquiry and questionnaire submissions.
//
// These templates are rendered server-side via `render()` from
// @react-email/components and passed to Resend as HTML. A plain-text fallback
// is always included alongside the HTML for email clients that don't render it.

import { CONTACT_EMAIL, REPLY_WITHIN, SITE_URL } from "@/lib/site-settings-data";
import { linkParts } from "@/lib/linkify";
import { formatEventDate } from "@/lib/field-format";
import {
  Html,
  Head,
  Body,
  Container,
  Section,
  Text,
  Hr,
  Link,
  Preview,
} from "@react-email/components";
import type { ReactNode } from "react";
import { triageVerdict, type InquiryTriage } from "@/lib/triage";

// ---------------------------------------------------------------------------
// Brand tokens (mirrored from globals.css)
// ---------------------------------------------------------------------------

const ACCENT = "#8a6e4b";
const FOREGROUND = "#0e0e0e";
const MUTED = "#6b6b6b";
const BG = "#fafaf7";
const BORDER = "#e7e4dd";

// Email-safe font stacks (custom fonts don't reliably render in email clients)
const SERIF = "Georgia, 'Times New Roman', serif";
const SANS =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

// ---------------------------------------------------------------------------
// Shared layout wrapper
// ---------------------------------------------------------------------------

export function BrandedEmailLayout({
  preview,
  children,
}: {
  preview?: string;
  children: ReactNode;
}) {
  return (
    <Html lang="en">
      <Head />
      {preview && <Preview>{preview}</Preview>}
      <Body
        style={{
          backgroundColor: BG,
          fontFamily: SANS,
          color: FOREGROUND,
          margin: 0,
          padding: 0,
        }}
      >
        <Container
          style={{
            maxWidth: "600px",
            margin: "0 auto",
            padding: "40px 24px",
          }}
        >
          {/* Header */}
          <Text
            style={{
              fontFamily: SERIF,
              fontSize: "22px",
              fontWeight: "normal",
              color: FOREGROUND,
              margin: "0 0 4px 0",
            }}
          >
            Julian Perez Photography
          </Text>
          <Hr
            style={{
              borderColor: ACCENT,
              borderWidth: "2px",
              width: "60px",
              margin: "0 0 32px 0",
              borderStyle: "solid",
            }}
          />

          {/* Content */}
          {children}

          {/* Footer */}
          <Hr
            style={{
              borderColor: BORDER,
              margin: "40px 0 24px 0",
            }}
          />
          <Text
            style={{
              fontSize: "12px",
              color: MUTED,
              lineHeight: "20px",
              margin: 0,
            }}
          >
            Based in NOVA · Serving the DMV
            <br />
            <Link
              href={SITE_URL}
              style={{ color: ACCENT }}
            >
              julianperezphotography.com
            </Link>
            {" · "}
            <Link href={`mailto:${CONTACT_EMAIL}`} style={{ color: ACCENT }}>
              {CONTACT_EMAIL}
            </Link>
          </Text>
          <Text
            style={{
              fontSize: "12px",
              color: MUTED,
              margin: "8px 0 0 0",
            }}
          >
            <Link
              href="https://instagram.com/julianperezphotography"
              style={{ color: ACCENT }}
            >
              Instagram
            </Link>
            {" · "}
            <Link
              href="https://facebook.com/julianperezphotographyllc"
              style={{ color: ACCENT }}
            >
              Facebook
            </Link>
            {" · "}
            <Link
              href="https://youtube.com/@julianperezphotography"
              style={{ color: ACCENT }}
            >
              YouTube
            </Link>
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

// ---------------------------------------------------------------------------
// Inquiry email (sent to Julian)
// ---------------------------------------------------------------------------

const SECTION_LABEL = {
  fontSize: "12px",
  textTransform: "uppercase" as const,
  letterSpacing: "0.1em",
  color: MUTED,
  margin: "0 0 8px 0",
};

type InquiryData = {
  name: string;
  email: string;
  phone?: string;
  service: string;
  eventDate?: string;
  location?: string;
  budget?: string;
  referral?: string;
  message: string;
};

// The muted lines a form's alert ends with (formAlertFooter in
// src/lib/email/notify.ts): where an answer goes and what to take out of it.
function AlertFooter({ lines }: { lines: string[] }) {
  if (!lines.length) return null;
  return (
    <Section style={{ margin: "16px 0 0 0" }}>
      {lines.map((line, i) => (
        <Text key={i} style={{ fontSize: "12px", color: MUTED, lineHeight: "18px", margin: "0 0 4px 0" }}>
          {line}
        </Text>
      ))}
    </Section>
  );
}

export function InquiryEmailTemplate({
  data,
  serviceName,
  triage,
  draftReplyUrl,
  callPrepUrl,
  projectUrl,
  notes = [],
  footer,
}: {
  data: InquiryData;
  serviceName: string;
  // What it says first, in the order given: a repeat inquiry held for the
  // owner (KEYLESS_INQUIRY) or one that couldn't be put on the project's
  // thread, and the address's other open projects. The text part says the
  // same lines.
  notes?: string[];
  // The AI assessment, when one came back in time. Owner-only.
  triage?: InquiryTriage | null;
  // The project page, when the inquiry was filed.
  projectUrl?: string;
  // The project page with Compose open on a reply, when the inquiry was filed.
  draftReplyUrl?: string;
  // The project's discovery-call guide, when the inquiry was filed.
  callPrepUrl?: string;
  // The lines it ends with: where an answer goes.
  footer: string[];
}) {
  const fields: [string, string | undefined][] = [
    ["Name", data.name],
    ["Email", data.email],
    ["Phone", data.phone],
    ["Service", serviceName],
    ["Date", formatEventDate(data.eventDate) || data.eventDate],
    ["Location", data.location],
    ["Budget", data.budget],
    ["Referral", data.referral],
  ];

  return (
    <>
      <Text
        style={{
          fontFamily: SERIF,
          fontSize: "20px",
          color: FOREGROUND,
          margin: "0 0 24px 0",
        }}
      >
        New inquiry
      </Text>
      {notes.map((note, i) => (
        <Text key={i} style={{ fontSize: "14px", color: FOREGROUND, margin: "0 0 12px 0" }}>
          {note}
        </Text>
      ))}

      {triage ? (
        <Section style={{ border: `1px solid ${BORDER}`, padding: "12px 16px", margin: "0 0 24px 0" }}>
          <Text style={SECTION_LABEL}>AI assessment</Text>
          <Text style={{ fontSize: "14px", fontWeight: 600, color: FOREGROUND, margin: "0 0 6px 0" }}>
            {triageVerdict(triage)}
          </Text>
          <Text style={{ fontSize: "14px", color: FOREGROUND, lineHeight: "20px", margin: "0 0 6px 0" }}>
            {triage.summary}
          </Text>
          {triage.fitReason || triage.urgencyReason ? (
            <Text style={{ fontSize: "12px", color: MUTED, lineHeight: "18px", margin: 0 }}>
              {[triage.fitReason, triage.urgencyReason].filter(Boolean).join(" ")}
            </Text>
          ) : null}
        </Section>
      ) : null}

      {fields.map(([label, value]) =>
        value ? (
          <Text
            key={label}
            style={{
              fontSize: "14px",
              color: FOREGROUND,
              margin: "0 0 6px 0",
              lineHeight: "20px",
            }}
          >
            <span style={{ color: MUTED }}>{label}:</span> {value}
          </Text>
        ) : null,
      )}

      <Section
        style={{
          borderLeft: `3px solid ${ACCENT}`,
          paddingLeft: "16px",
          margin: "20px 0",
        }}
      >
        <Text style={SECTION_LABEL}>Message</Text>
        <Text
          style={{
            fontSize: "14px",
            color: FOREGROUND,
            lineHeight: "22px",
            margin: 0,
            whiteSpace: "pre-wrap",
          }}
        >
          {data.message}
        </Text>
      </Section>

      {draftReplyUrl ? <PillButton href={draftReplyUrl} label="Draft a reply" /> : null}
      {projectUrl ? (
        <Text style={{ fontSize: "14px", margin: "0 0 8px 0" }}>
          <Link href={projectUrl} style={{ color: ACCENT }}>
            Open the project
          </Link>
        </Text>
      ) : null}
      {callPrepUrl ? (
        <Text style={{ fontSize: "14px", margin: "0 0 8px 0" }}>
          <Link href={callPrepUrl} style={{ color: ACCENT }}>
            Prep for the call
          </Link>
        </Text>
      ) : null}

      <AlertFooter lines={footer} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Questionnaire email (sent to Julian)
// ---------------------------------------------------------------------------

// A field is either a plain `value` (string) or a `files` array for uploaded
// attachments. Keeping the arms as discrete properties — rather than a single
// HTML string — lets the renderer emit real `<a>` elements so React's
// auto-escaping handles any filename characters safely. Filenames originate
// from client uploads and must never be trusted as HTML. A file's `url` is its
// link through the site's file route, never its private storage address.
type EmailFieldValue =
  | { label: string; value: string }
  | { label: string; files: { url: string; name: string }[] };

type SectionBlock = {
  title: string;
  fields: EmailFieldValue[];
};

export function QuestionnaireEmailTemplate({
  questionnaireTitle,
  serviceTitle,
  submittedAt,
  sections,
  planLabel,
  projectUrl,
  notes = [],
  footer,
}: {
  questionnaireTitle: string;
  serviceTitle: string;
  submittedAt: string;
  sections: SectionBlock[];
  // The plan whose PDF is attached ("Wedding Day Plan"), when one is.
  planLabel?: string;
  // The project the answers were saved on or held on, when there is one.
  projectUrl?: string;
  // What it says first, about where the answers went, in the order given:
  // held for review or only filling empty fields (KEYLESS_ANSWERS), a link
  // that named another project, the address's other open projects, held
  // answers these replaced, and where uploads are when no project holds them
  // (the rows then list their names, with no links). The text part says the
  // same lines.
  notes?: string[];
  // The lines it ends with: where an answer goes.
  footer: string[];
}) {
  return (
    <>
      <Text
        style={{
          fontFamily: SERIF,
          fontSize: "20px",
          color: FOREGROUND,
          margin: "0 0 4px 0",
        }}
      >
        {questionnaireTitle}
      </Text>
      <Text style={{ fontSize: "13px", color: MUTED, margin: "0 0 24px 0" }}>
        {serviceTitle} · {submittedAt}
      </Text>
      {notes.map((note, i) => (
        <Text key={i} style={{ fontSize: "14px", color: FOREGROUND, margin: "0 0 12px 0" }}>
          {note}
        </Text>
      ))}
      {projectUrl ? <PillButton href={projectUrl} label="Open the project" /> : null}

      {planLabel && (
        <Section
          style={{
            backgroundColor: "#ffffff",
            border: `1px solid ${ACCENT}`,
            borderRadius: "8px",
            padding: "16px 20px",
            margin: "0 0 24px 0",
          }}
        >
          <Text
            style={{
              fontSize: "13px",
              color: FOREGROUND,
              margin: "0",
            }}
          >
            {`${planLabel} PDF is attached to this email.`}
          </Text>
        </Section>
      )}

      {sections.map((section, si) => (
        <Section key={si} style={{ margin: "0 0 24px 0" }}>
          <Text
            style={{
              fontSize: "11px",
              textTransform: "uppercase" as const,
              letterSpacing: "0.15em",
              color: ACCENT,
              fontWeight: "bold",
              margin: "0 0 12px 0",
              borderBottom: `1px solid ${BORDER}`,
              paddingBottom: "6px",
            }}
          >
            {section.title}
          </Text>
          {section.fields.map((field, fi) => (
            <div key={fi} style={{ margin: "0 0 10px 0" }}>
              <Text
                style={{
                  fontSize: "12px",
                  color: MUTED,
                  margin: "0 0 2px 0",
                }}
              >
                {field.label}
              </Text>
              {"files" in field ? (
                // File-attachment fields render as real React links so the
                // filename (which is user-supplied) is escaped by React
                // rather than concatenated into an HTML string.
                <div
                  style={{
                    fontSize: "14px",
                    color: FOREGROUND,
                    lineHeight: "22px",
                    margin: 0,
                  }}
                >
                  {field.files.map(({ name, url }, i) => (
                    <div key={i}>
                      •{" "}
                      <Link
                        href={url}
                        style={{ color: ACCENT, textDecoration: "underline" }}
                      >
                        {name}
                      </Link>
                    </div>
                  ))}
                </div>
              ) : (
                <Text
                  style={{
                    fontSize: "14px",
                    color: FOREGROUND,
                    lineHeight: "22px",
                    margin: 0,
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {field.value}
                </Text>
              )}
            </div>
          ))}
        </Section>
      ))}
      <AlertFooter lines={footer} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Client confirmation email (sent to the client)
// ---------------------------------------------------------------------------

export function ClientConfirmationTemplate({
  clientName,
  questionnaireTitle,
  planLabel,
}: {
  clientName: string;
  questionnaireTitle?: string;
  // The plan whose PDF is attached ("Wedding Day Plan"), when one is.
  planLabel?: string;
}) {
  const isQuestionnaire = !!questionnaireTitle;

  return (
    <>
      <Text
        style={{
          fontSize: "15px",
          color: FOREGROUND,
          lineHeight: "24px",
          margin: "0 0 16px 0",
        }}
      >
        Hi {clientName.split(" ")[0]},
      </Text>

      <Text
        style={{
          fontSize: "15px",
          color: FOREGROUND,
          lineHeight: "24px",
          margin: "0 0 24px 0",
        }}
      >
        {isQuestionnaire
          ? `Thanks so much for filling out your ${questionnaireTitle?.toLowerCase().replace(" questionnaire", "")} questionnaire! It's in my inbox. I'll review everything and reach out with next steps ${REPLY_WITHIN}.`
          : `Thanks so much for reaching out! Your inquiry is in my inbox. I'll review it and get back to you ${REPLY_WITHIN}.`}
      </Text>

      {planLabel && (
        <Section
          style={{
            backgroundColor: "#ffffff",
            border: `1px solid ${ACCENT}`,
            borderRadius: "8px",
            padding: "20px 24px",
            margin: "0 0 24px 0",
          }}
        >
          <Text
            style={{
              fontFamily: SERIF,
              fontSize: "16px",
              color: FOREGROUND,
              margin: "0 0 12px 0",
            }}
          >
            {`Your ${planLabel}`}
          </Text>
          <Text
            style={{
              fontSize: "13px",
              color: MUTED,
              margin: "0",
              lineHeight: "20px",
            }}
          >
            {`A PDF copy of your ${planLabel} is attached to this email. Save or print it if you like.`}
          </Text>
        </Section>
      )}

      <Text style={{ fontSize: "14px", color: MUTED, lineHeight: "22px" }}>
        In the meantime, feel free to reply anytime with questions.
      </Text>

      <Text style={{ fontSize: "15px", color: FOREGROUND, lineHeight: "24px", margin: "16px 0 0 0" }}>
        Talk soon,
        <br />
        Julian
      </Text>
    </>
  );
}

// ---------------------------------------------------------------------------
// Shared pill button
// ---------------------------------------------------------------------------

function PillButton({ href, label }: { href: string; label: string }) {
  return (
    <Section style={{ margin: "24px 0" }}>
      <Link
        href={href}
        style={{
          backgroundColor: FOREGROUND,
          color: "#ffffff",
          padding: "12px 24px",
          borderRadius: "9999px",
          textDecoration: "none",
          fontSize: "14px",
          display: "inline-block",
        }}
      >
        {label}
      </Link>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Magic-link sign-in email (portal client or admin)
// ---------------------------------------------------------------------------

export function MagicLinkEmailTemplate({
  link,
  kind,
}: {
  link: string;
  kind: "portal" | "admin";
}) {
  const isAdmin = kind === "admin";
  return (
    <>
      <Text
        style={{
          fontFamily: SERIF,
          fontSize: "20px",
          color: FOREGROUND,
          margin: "0 0 16px 0",
        }}
      >
        {isAdmin ? "Your admin sign-in link" : "Your sign-in link"}
      </Text>
      <Text
        style={{
          fontSize: "15px",
          color: FOREGROUND,
          lineHeight: "24px",
          margin: "0 0 8px 0",
        }}
      >
        {isAdmin
          ? "Here's your secure link to the admin dashboard."
          : "Here's your secure link to your client portal. No password needed."}
      </Text>
      <PillButton
        href={link}
        label={isAdmin ? "Open the admin dashboard →" : "Open your portal →"}
      />
      <Text
        style={{ fontSize: "13px", color: MUTED, lineHeight: "20px", margin: 0 }}
      >
        This link expires in 20 minutes. If you didn&rsquo;t ask for it, you
        can ignore this email.
      </Text>
    </>
  );
}

// ---------------------------------------------------------------------------
// Generic notification email (sign-in-free updates to a client or to Julian)
// ---------------------------------------------------------------------------

// One thing in a notification's list: a title, a line about it, and a link
// to act on it.
export type NotificationItem = { title: string; text: string; link: { label: string; href: string } };

export function NotificationEmailTemplate({
  heading,
  lines,
  items,
  cta,
}: {
  heading: string;
  lines: string[];
  items?: NotificationItem[];
  cta?: { label: string; href: string };
}) {
  return (
    <>
      <Text
        style={{
          fontFamily: SERIF,
          fontSize: "20px",
          color: FOREGROUND,
          margin: "0 0 16px 0",
        }}
      >
        {heading}
      </Text>
      {lines.map((line, i) => (
        <Text
          key={i}
          style={{
            fontSize: "15px",
            color: FOREGROUND,
            lineHeight: "24px",
            margin: "0 0 12px 0",
          }}
        >
          {line}
        </Text>
      ))}
      {items?.length ? (
        <Section style={{ margin: "4px 0 20px 0" }}>
          {items.map((item, i) => (
            <Section key={i} style={{ borderTop: `1px solid ${BORDER}`, padding: "12px 0" }}>
              <Text style={{ fontSize: "15px", fontWeight: 600, color: FOREGROUND, margin: "0 0 4px 0" }}>
                {item.title}
              </Text>
              <Text style={{ fontSize: "14px", color: FOREGROUND, lineHeight: "20px", margin: "0 0 6px 0" }}>
                {item.text}
              </Text>
              <Link href={item.link.href} style={{ fontSize: "14px", color: ACCENT, textDecoration: "underline" }}>
                {item.link.label}
              </Link>
            </Section>
          ))}
        </Section>
      ) : null}
      {cta && <PillButton href={cta.href} label={cta.label} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Pipeline email (a freeform, Julian-edited body — see email-pipeline.ts)
// ---------------------------------------------------------------------------

// Turn bare URLs in a paragraph into branded accent links, with the
// sentence's own punctuation left outside them (src/lib/linkify.ts).
function linkify(text: string): ReactNode[] {
  return linkParts(text).map((part, i) =>
    part.href ? (
      <Link key={i} href={part.href} style={{ color: ACCENT, textDecoration: "underline" }}>
        {part.text}
      </Link>
    ) : (
      part.text
    ),
  );
}

// Render the (edited) body as branded paragraphs with clickable links.
// Paragraphs are blank-line separated; single newlines become line breaks.
export function PipelineEmailTemplate({ body }: { body: string }) {
  return (
    <>
      {body.split(/\n{2,}/).map((p, i) => (
        <Text
          key={i}
          style={{
            fontSize: "15px",
            color: FOREGROUND,
            lineHeight: "24px",
            margin: "0 0 16px 0",
            whiteSpace: "pre-line",
          }}
        >
          {linkify(p)}
        </Text>
      ))}
    </>
  );
}
