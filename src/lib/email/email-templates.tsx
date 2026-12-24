// Branded React Email templates: the form alerts, the client's confirmation,
// sign-in links, notifications (invites, notices and alerts, whose lines may
// name links), and Julian's written email. Written email is drawn from its
// tree (src/lib/rich-text.ts) as React elements, never as raw HTML
// (RichEmailBody), and older text bodies as paragraphs with their addresses
// linked.
//
// These templates are rendered server-side via `render()` from
// @react-email/components and passed to Resend as HTML. A plain-text fallback
// is always included alongside the HTML for email clients that don't render it.

import { CONTACT_EMAIL, REPLY_WITHIN, SITE_URL } from "@/lib/site-settings-data";
import type { ChangedRow } from "@/lib/answer-changes";
import { linkParts } from "@/lib/linkify";
import { formatEventDate } from "@/lib/field-format";
import {
  asBlocks,
  isSafeHref,
  shownBeside,
  siteWordsOf,
  wordsOf,
  type RichNode,
  type SiteWords,
} from "@/lib/rich-text";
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
import { Fragment, type ReactNode } from "react";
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
  // The bundle asked about, by its name.
  bundle?: string;
  eventDate?: string;
  location?: string;
  budget?: string;
  referral?: string;
  message: string;
};

// What heads an inquiry's key details the alert doesn't show elsewhere
// (newKeyDetails in src/lib/triage.ts), in its HTML and its text part.
export const ALSO_MENTIONED = "Also mentioned:";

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
  details = [],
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
  // thread, who else is on the date, and the address's other open projects.
  // The text part says the same lines.
  notes?: string[];
  // The AI assessment, when one came back in time. Owner-only.
  triage?: InquiryTriage | null;
  // What the assessment picked out that nothing else in the alert says.
  details?: string[];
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
    ["Bundle", data.bundle],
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
          {details.length ? (
            <>
              <Text style={{ fontSize: "14px", color: FOREGROUND, lineHeight: "20px", margin: "10px 0 0 0" }}>
                {ALSO_MENTIONED}
              </Text>
              {details.map((detail, i) => (
                <Text key={i} style={{ fontSize: "14px", color: FOREGROUND, lineHeight: "20px", margin: 0 }}>
                  - {detail}
                </Text>
              ))}
            </>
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
  changes,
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
  // What it says first: what changed in the answers a project had
  // (answerChanges in src/lib/answer-changes.ts), under its own line.
  changes?: { title: string; rows: ChangedRow[] };
  // Then the lines about where the answers went, in the order given: nothing
  // changed (CHANGED_ANSWERS), the project's details they replaced, held for
  // review, only filling empty fields or there already (KEYLESS_ANSWERS), what
  // a booked project keeps though they gave another, who else is on the date
  // they gave it, a link that named another project, the address's other open
  // projects, held answers these replaced, and where uploads are when no
  // project holds them (the rows then list their names, with no links). The
  // text part says the same lines in the same order.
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
      {changes ? (
        <Section style={{ borderLeft: `3px solid ${ACCENT}`, paddingLeft: "16px", margin: "0 0 20px 0" }}>
          <Text style={{ fontSize: "14px", fontWeight: 600, color: FOREGROUND, margin: "0 0 8px 0" }}>
            {changes.title}
          </Text>
          {changes.rows.map((row, i) => (
            <div key={i} style={{ margin: "0 0 10px 0" }}>
              <Text style={{ fontSize: "12px", color: MUTED, margin: "0 0 2px 0" }}>{row.label}</Text>
              <Text
                style={{ fontSize: "14px", color: FOREGROUND, lineHeight: "22px", margin: 0, whiteSpace: "pre-wrap" }}
              >
                {`Was: ${row.was}`}
              </Text>
              <Text
                style={{ fontSize: "14px", color: FOREGROUND, lineHeight: "22px", margin: 0, whiteSpace: "pre-wrap" }}
              >
                {`Now: ${row.now}`}
              </Text>
            </div>
          ))}
        </Section>
      ) : null}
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

// A piece of a notification's line: words, or words linked ("sign in here").
export type EmailLinePart = string | { text: string; href: string };

// One line of a notification: words, words with links among them, or a
// written message drawn as it was written (RichEmailBody), with the host,
// address or number beside each link that isn't the site's own when
// `hosts` is set (an alert to Julian about a client's message).
export type NotificationLine =
  | string
  | readonly EmailLinePart[]
  | { rich: readonly RichNode[]; hosts?: boolean; words?: SiteWords };

const LINE_STYLE = {
  fontSize: "15px",
  color: FOREGROUND,
  lineHeight: "24px",
  margin: "0 0 12px 0",
};

export function NotificationEmailTemplate({
  heading,
  lines,
  items,
  cta,
  footer,
}: {
  heading: string;
  lines: readonly NotificationLine[];
  items?: NotificationItem[];
  cta?: { label: string; href: string };
  // The muted lines it ends with, word for word (an alert's: where an answer
  // goes and what to take out of it).
  footer?: string[];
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
      {lines.map((line, i) =>
        typeof line === "string" ? (
          <Text key={i} style={LINE_STYLE}>
            {line}
          </Text>
        ) : "rich" in line ? (
          <Section key={i} style={{ margin: "0 0 12px 0" }}>
            <RichEmailBody nodes={line.rich} hosts={line.hosts} words={line.words} spacing={12} />
          </Section>
        ) : (
          <Text key={i} style={LINE_STYLE}>
            {line.map((part, j) =>
              typeof part === "string" ? (
                <Fragment key={j}>{part}</Fragment>
              ) : (
                <Link key={j} href={part.href} style={{ color: ACCENT, textDecoration: "underline" }}>
                  {part.text}
                </Link>
              ),
            )}
          </Text>
        ),
      )}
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
      {footer ? <AlertFooter lines={footer} /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Written email (Compose, a relay, a client's message in an alert)
// ---------------------------------------------------------------------------

// How RichEmailBody draws: the site's own links, whether other links show
// what's beside them, the space under each block, and whether the words
// are in a quote (muted) or a list (no space under a paragraph).
type EmailDrawing = {
  site: (href: string) => string | undefined;
  hosts: boolean;
  gap: string;
  quoted: boolean;
  nested: boolean;
};

const emailEach = (list: readonly RichNode[], how: EmailDrawing): ReactNode[] =>
  list.map((node, i) => emailNode(node, i, how));

function emailNode(node: RichNode, key: number, how: EmailDrawing): ReactNode {
  const color = how.quoted ? MUTED : FOREGROUND;
  const inner = { ...how, nested: true };
  switch (node.type) {
    case "text":
      return <Fragment key={key}>{node.text}</Fragment>;
    case "br":
      return <br key={key} />;
    case "strong":
    case "em":
    case "u":
    case "s": {
      const Mark = node.type;
      return <Mark key={key}>{emailEach(node.children, how)}</Mark>;
    }
    case "a": {
      const words = emailEach(node.children, how);
      if (!isSafeHref(node.href)) return <Fragment key={key}>{words}</Fragment>;
      const beside =
        how.hosts && how.site(node.href) === undefined ? shownBeside(node.href, wordsOf(node.children)) : undefined;
      return (
        <Fragment key={key}>
          <Link href={node.href} style={{ color: ACCENT, textDecoration: "underline" }}>
            {words}
          </Link>
          {beside ? <span style={{ color: MUTED }}>{` (${beside})`}</span> : null}
        </Fragment>
      );
    }
    case "p":
      return (
        <Text key={key} style={{ fontSize: "15px", color, lineHeight: "24px", margin: how.nested ? "0" : how.gap }}>
          {emailEach(node.children, how)}
        </Text>
      );
    case "ul":
    case "ol": {
      const List = node.type;
      return (
        <List
          key={key}
          style={{
            margin: how.nested ? "4px 0 0 0" : how.gap,
            padding: "0 0 0 24px",
            fontSize: "15px",
            lineHeight: "24px",
            color,
          }}
        >
          {emailEach(node.children, inner)}
        </List>
      );
    }
    case "li":
      return (
        <li key={key} style={{ margin: "0 0 4px 0" }}>
          {emailEach(node.children, inner)}
        </li>
      );
    case "blockquote":
      return (
        <blockquote
          key={key}
          style={{ margin: how.nested ? "4px 0 0 0" : how.gap, padding: "0 0 0 12px", borderLeft: `3px solid ${ACCENT}` }}
        >
          {emailEach(asBlocks(node.children), { ...how, quoted: true })}
        </blockquote>
      );
  }
}

// Written email as it was written, from its tree: paragraphs as the
// pipeline email's, lists and items, a quote with a left accent border,
// bold, italics, underline, strike-through and line breaks, and each link
// an accent link showing its words. An href the link rule refuses draws as
// its words alone. With `hosts`, a link that isn't the site's own (one
// `words` doesn't name) shows its host, address or number after its words,
// muted, unless the words already say it: an alert to Julian, never an
// email to a client. `spacing` is the space under each block, in pixels.
export function RichEmailBody({
  nodes,
  hosts = false,
  words,
  spacing = 16,
}: {
  nodes: readonly RichNode[];
  hosts?: boolean;
  words?: SiteWords;
  spacing?: number;
}) {
  const how: EmailDrawing = { site: siteWordsOf(words), hosts, gap: `0 0 ${spacing}px 0`, quoted: false, nested: false };
  return <>{emailEach(asBlocks(nodes), how)}</>;
}

// ---------------------------------------------------------------------------
// Pipeline email (Julian's own, from Compose: see email-pipeline.ts)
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

// Julian's email: written HTML's tree (`nodes`, from Compose or a draft,
// drawn by RichEmailBody), or a text body (`body`, from a page still open
// from before, drawn as paragraphs split at blank lines, single newlines
// kept as line breaks, and each address linked as itself).
export function PipelineEmailTemplate(props: { body: string } | { nodes: readonly RichNode[] }) {
  if ("nodes" in props) return <RichEmailBody nodes={props.nodes} />;
  return (
    <>
      {props.body.split(/\n{2,}/).map((p, i) => (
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
