// Whether an email to julian@ from someone on no project is a new inquiry
// worth a project: strict, because a miss only leaves it in Gmail, while a
// false start puts spam on the board. The sender must be verified, write
// fresh (not a reply), to the studio address, in words about photography,
// without a sales pitch or a page of links. Pure.

import { SUBJECT_PREFIX } from "./inbound";

export type InquiryProblem =
  | "unverified"
  | "reply"
  | "not-addressed"
  | "no-text"
  | "links"
  | "pitch"
  | "not-photography";

// At most this many email-born inquiries in any 24 hours.
export const INQUIRY_CAP = 5;
export function capReached(count: number): boolean {
  return count >= INQUIRY_CAP;
}

// Phrases that mark a pitch to the studio rather than a client.
export const PITCH = [
  "seo",
  "backlink",
  "backlinks",
  "guest post",
  "link building",
  "first page of google",
  "rank on google",
  "web design",
  "website design",
  "website development",
  "website redesign",
  "app development",
  "digital marketing",
  "lead generation",
  "photo editing service",
  "photo editing services",
  "retouching service",
  "retouching services",
  "clipping path",
  "background removal",
  "outsourcing",
  "white label",
  "crypto",
  "bitcoin",
  "forex",
  "loan",
  "loans",
  "casino",
  "sponsored post",
  "partnership opportunity",
  "unsubscribe",
  "opt out",
  "verify your account",
];

// Words that start the way photography and booking words do, in English and
// a little Spanish, and the services the studio offers. Matched at the start
// of a word, so "photo" finds photos and photographer, "foto" finds fotógrafo.
export const PHOTO_WORDS = [
  "photo",
  "picture",
  "pics",
  "shoot",
  "session",
  "wedding",
  "engage",
  "elope",
  "elopement",
  "newborn",
  "maternity",
  "headshot",
  "portrait",
  "family",
  "event",
  "graduat",
  "senior",
  "pet",
  "film",
  "video",
  "book",
  "availab",
  "pric",
  "rate",
  "quote",
  "package",
  "date",
  "proposal",
  "anniversary",
  "birthday",
  "baby",
  "brand",
  "corporate",
  "concert",
  "real estate",
  "model",
  "quince",
  "foto",
  "boda",
  "sesion",
  "precio",
  "fecha",
  "cumpleanos",
];

// Lower case, accents removed, so "Sesión" and "sesion" read the same.
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phrase = (p: string) => fold(p).split(/\s+/).map(escape).join("\\s+");
// A whole phrase: no letter or digit on either side ("seo" isn't in "deseo").
const PITCH_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${PITCH.map(phrase).join("|")})(?![\\p{L}\\p{N}])`, "u");
// A word's start ("photo" is in "photographer").
const PHOTO_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${PHOTO_WORDS.map(phrase).join("|")})`, "u");

export type InquiryCandidate = {
  // Cloudflare's result says the sender is who the From line names.
  verified: boolean;
  inReplyTo?: string;
  references?: string;
  subject: string;
  // Every To and Cc address, bare.
  recipients: string[];
  // The studio's own addresses: where the Worker says it was delivered, and
  // the contact email.
  studio: string[];
  // The new part of the message (quoted history removed).
  text: string;
};

// The first reason this email isn't made a new inquiry, or null when it is.
export function inquiryProblem(m: InquiryCandidate): InquiryProblem | null {
  if (!m.verified) return "unverified";
  if (m.inReplyTo?.trim() || m.references?.trim() || SUBJECT_PREFIX.test(m.subject)) return "reply";
  const studio = new Set(m.studio.map((a) => a.toLowerCase()));
  if (!m.recipients.some((r) => studio.has(r.toLowerCase())) || m.recipients.length > 5) return "not-addressed";
  const text = m.text.replace(/\s+/g, " ").trim();
  if (text.length < 20) return "no-text";
  if ((text.match(/https?:\/\//gi) ?? []).length > 5) return "links";
  const words = fold(`${m.subject} ${text}`);
  if (PITCH_RE.test(words)) return "pitch";
  if (!PHOTO_RE.test(words)) return "not-photography";
  return null;
}
