// POST /api/admin/draft-copy: owner-only. Drafts website copy for review in
// Studio: a journal post from a topic (title, excerpt, body, tags), the same
// started from one of his projects, or a service or portfolio page's tagline,
// description and intro from its live copy. Never publishes. A journal post's
// body and excerpt carry only the web addresses in Julian's topic, or in his own
// lines, and its title and excerpt end on a whole word within what Studio takes.
// No-ops (`drafted: false`) without a key, or for a page the site doesn't show.
//
// Client data is read for a post from a project alone (`project`), or from every
// session of its booking (`all`), and only what he ticked goes to the AI. The
// page sends which things are ticked, by session, each with a fingerprint of the
// words it showed, and of its own only the towns and his few lines. The project is read again here (src/lib/journal-read.ts), with whether
// a post may be made of it at all: his answer about sharing and theirs, answers
// waiting for review, the kids, a surprise, the date and the status. Anything
// that stops it, or that he ticked and reads differently now, is refused (409)
// before the AI is asked, and one session of several that can't be written about
// stops them all. A draft that comes is noted in the activity log of every
// session it used, so a later no can name it, and checked for what shouldn't be posted
// (src/lib/post-check.ts), which is pointed out and never changed. No report of
// a failure here carries a word of the project, the provider's own among them.

export const runtime = "nodejs";

import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { apiError, defineRoute } from "@/lib/api-route";
import { generateText, aiEnabled, aiModel, extractJsonObject } from "@/lib/ai/ai";
import { fitted, journalRequest } from "@/lib/ai/journal-post";
import { AVOID_LINE, NO_EM_DASHES } from "@/lib/ai/ai-voice";
import { getService, getPortfolio } from "@/lib/content";
import { noteJournalDraft } from "@/lib/clients";
import {
  EXCERPT_MAX,
  LINES_MAX,
  MORE_MAX,
  POST_LINES,
  POST_REFUSAL,
  POST_TYPES,
  REQUEST_MAX,
  TITLE_MAX,
  TOWN_MAX,
  readsOf,
  stopLine,
  type Tick,
} from "@/lib/journal-words";
import { readPostOffer } from "@/lib/journal-read";
import { linkParts, neutraliseLinks } from "@/lib/linkify";
import { plainError } from "@/lib/plain-error";
import { checkPost } from "@/lib/post-check";
import { isRecordId } from "@/lib/record-id";

const ROUTE = "admin/draft-copy";
const FAILED = "Couldn't draft right now. Try again.";

const page = {
  slug: z.string().min(1).max(100),
  mode: z.enum(["tighten", "rewrite", "fresh"]),
  angle: z.string().max(500).optional(),
};

const ticks = (max: number) =>
  z.array(z.object({ key: z.string().min(1).max(160), print: z.string().min(1).max(40) })).max(max).default([]);

const schema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("service"), ...page }),
  z.object({ kind: z.literal("portfolio"), ...page }),
  z.object({
    kind: z.literal("journal"),
    topic: z.string().trim().min(1).max(2000),
    postType: z.string().trim().max(80).optional(),
  }),
  z.object({
    kind: z.literal("project"),
    project: z.string().refine(isRecordId),
    postType: z.enum(POST_TYPES).optional(),
    // About its whole booking, not that session alone.
    all: z.boolean().default(false),
    sessions: z
      .array(
        z.object({
          id: z.string().refine(isRecordId),
          facts: ticks(40),
          more: ticks(500),
          town: z.string().trim().max(TOWN_MAX).optional(),
        }),
      )
      .min(1)
      .max(40),
    lines: z.string().trim().max(LINES_MAX).optional(),
  }),
]);

const copySchema = z.object({
  tagline: z.string().max(300).default(""),
  description: z.string().max(800).default(""),
  intro: z.array(z.string().max(2000)).max(8).default([]),
});

const postSchema = z.object({
  title: z.string().max(200),
  excerpt: z.string().max(600).default(""),
  body: z.string().max(20000),
  tags: z.array(z.string().max(60)).max(12).default([]),
});

const MODE_INSTRUCTION: Record<string, string> = {
  tighten:
    "Keep the existing meaning and Julian's voice; make it crisper, tighter, and more compelling. Cut filler; don't change the offering.",
  rewrite:
    "Rewrite the copy fresh while keeping the same offering and facts. Vary the structure and phrasing from the current version.",
  fresh:
    "Draft this copy from scratch for the subject, based on its title and the angle (the current copy is thin or missing).",
};

const PAGE_PROMPT = [
  "You are helping Julian Perez, a wedding and portrait photographer in the DMV (DC, Maryland, Virginia), write the marketing copy for a page on his website. Write in his voice: warm, genuine, and confident without hype; benefit-focused and specific, never generic or salesy. Speak to the prospective client.",
  "",
  "Use ONLY the facts in the current copy and the page's subject. Never invent prices, package names, specific statistics, or claims that aren't supported by what you're given.",
  "",
  `${AVOID_LINE} ${NO_EM_DASHES}`,
  "",
  "Return STRICT JSON and nothing else:",
  "{",
  '  "tagline": "a short, punchy one-line tagline (<= 80 characters)",',
  '  "description": "a 1-2 sentence summary for the page header and listings (<= 240 characters)",',
  '  "intro": ["1-3 short philosophy / benefit paragraphs shown above the packages"]',
  "}",
  'For a portfolio page, "intro" may be an empty array.',
].join("\n");

const JOURNAL_PROMPT = [
  "You are Julian Perez, a wedding and portrait photographer based in the DMV (DC, Maryland, Virginia), writing a post for the journal on your own website. Write in your own warm, genuine, documentary-minded voice: personal and grounded, never generic or salesy.",
  "",
  "Work from the topic you're given, plus general non-fabricated knowledge. NEVER invent specific client names, prices, statistics, dates, or quotes. If a specific detail would strengthen the post but isn't provided, write around it or leave a short [bracket] for Julian to fill in.",
  "",
  "Structure it like a real blog post: an inviting opening, a few short well-paced paragraphs of substance, and a natural closing. Keep paragraphs short and readable. Plain prose only, with no markdown symbols or heading syntax (Julian formats in his editor).",
  "",
  `${AVOID_LINE} ${NO_EM_DASHES}`,
  "",
  "Return STRICT JSON and nothing else:",
  "{",
  '  "title": "a specific, inviting post title (<= 110 characters)",',
  '  "excerpt": "a 1-2 sentence teaser for the index and social cards (<= 270 characters)",',
  '  "body": "the full post as plain prose, paragraphs separated by a blank line",',
  '  "tags": ["3-6 short lowercase keyword tags"]',
  "}",
].join("\n");

// A draft the model returned that doesn't read as the JSON asked for.
function unreadable(kind: string) {
  const what = kind === "journal" || kind === "project" ? "Journal" : "Copy";
  Sentry.captureException(new Error(`${what} draft JSON failed validation`), {
    tags: { route: ROUTE, stage: "parse", kind, model: aiModel() },
    level: "warning",
  });
  return apiError(502, "Couldn't read the draft. Try again.");
}

// The journal post in a reply, with its title and excerpt as long as Studio
// takes and only the web addresses in `from` (what Julian typed) kept in its
// words: any other is invented, and becomes "[link]" for him to fill in. Null
// for a reply that isn't one.
function postIn(raw: string, from: string) {
  const valid = postSchema.safeParse(extractJsonObject(raw));
  if (!valid.success || !valid.data.title.trim() || !valid.data.body.trim()) return null;
  const given = linkParts(from).flatMap((p) => (p.href ? [p.href] : []));
  const { title, excerpt, body, tags } = valid.data;
  return {
    title: fitted(title, TITLE_MAX),
    excerpt: fitted(neutraliseLinks(excerpt, given), EXCERPT_MAX),
    body: neutraliseLinks(body, given),
    tags,
  };
}

// What he ticked, from what the project offers now, or null when one isn't there
// any more or reads differently than when he ticked it.
function picked<T extends Tick>(offered: readonly T[], ticked: readonly Tick[]): T[] | null {
  const prints = new Map(ticked.map((t) => [t.key, t.print]));
  const found = offered.filter((o) => prints.get(o.key) === o.print);
  return found.length === prints.size ? found : null;
}

type FromProject = Extract<z.infer<typeof schema>, { kind: "project" }>;

// A post from one project or a whole booking: checked, asked for, noted on each
// session and looked over.
async function draftFromProject(data: FromProject): Promise<Response | Record<string, unknown>> {
  const report = (error: Error, stage: string, level?: "warning") =>
    Sentry.captureException(error, { tags: { route: ROUTE, stage, kind: data.kind, model: aiModel() }, ...(level ? { level } : {}) });
  let offer;
  try {
    offer = await readPostOffer(data.project, ROUTE, { all: data.all });
  } catch (err) {
    report(plainError("Reading a project for a journal post failed", err), "project-facts");
    return apiError(503, POST_REFUSAL.unread);
  }
  if (!offer) return apiError(404, POST_LINES.gone);
  const { start, insides } = offer;
  const [stop] = start.stops;
  if (!start.ready) return apiError(409, stop ? stopLine(stop) : POST_REFUSAL.changed);

  // The sessions he saw, no more and no fewer: one may have joined the booking
  // since, or left it.
  const asked = new Map(data.sessions.map((s) => [s.id, s]));
  if (asked.size !== start.sessions.length || data.sessions.length !== asked.size) return apiError(409, POST_REFUSAL.changed);
  const sessions = [];
  for (const [i, shown] of start.sessions.entries()) {
    const ticked = asked.get(shown.id);
    const facts = ticked && picked(shown.facts, ticked.facts);
    const more = ticked && picked(shown.more.flatMap((g) => g.items), ticked.more);
    if (!facts || !more) return apiError(409, POST_REFUSAL.changed);
    sessions.push({ facts, more, town: ticked.town, inside: insides[i] });
  }
  const lines = data.lines ?? "";
  const more = sessions.flatMap((s) => s.more);
  if (!lines && !more.some((w) => w.says)) return apiError(422, POST_REFUSAL.needsLines);
  const request = journalRequest({ sessions, lines, postType: data.postType });
  if (readsOf(more, lines, sessions.length) > MORE_MAX || request.system.length + request.prompt.length > REQUEST_MAX) {
    return apiError(422, POST_REFUSAL.tooMuch);
  }

  let raw: string | null;
  try {
    raw = await generateText({ ...request, maxTokens: 2000, temperature: 0.6, roomToReason: true });
  } catch (err) {
    // A provider's error can hold what it was sent.
    report(plainError("Asking for a journal post failed", err), "ask");
    return apiError(502, FAILED);
  }
  if (!raw) return { ok: true, drafted: false };
  const post = postIn(raw, lines);
  if (!post) return unreadable(data.kind);

  const notes = await Promise.allSettled(start.sessions.map((s) => noteJournalDraft(s.id, post.title)));
  for (const note of notes) {
    if (note.status === "rejected") report(plainError("Noting a journal draft on its project failed", note.reason), "note", "warning");
  }
  const facts = sessions.flatMap((s) => s.facts);
  // The words of the names, places and vendors he ticked to use, and the towns.
  const using = [
    ...facts.filter((f) => /^(?:name|place):/.test(f.key)).map((f) => f.value),
    ...more.filter((w) => w.key.startsWith("vendor:")).map((w) => w.text),
    ...sessions.flatMap((s) => s.town ?? []),
  ];
  // A call's question may name someone as its answer may.
  const said = more.filter((w) => !w.key.startsWith("vendor:")).flatMap((w) => (w.key.startsWith("call:") ? [w.label, w.text] : [w.text]));
  const told = sessions.filter((s) => s.more.some((w) => w.key === "day:date")).map((s) => s.inside.day);
  const named = new Set(facts.filter((f) => f.key.startsWith("name:")).map((f) => f.value));
  const flags = checkPost(post, {
    names: insides.flatMap((s) => [...s.names, ...s.others]).filter((name) => !named.has(name)),
    words: said,
    using,
    addresses: insides.flatMap((s) => s.addresses),
    // Never the day of one he ticked, which another session may share.
    days: sessions.map((s) => s.inside.day).filter((day) => !told.includes(day)),
    kids: (["out", "shown", "none"] as const).find((rule) => insides.some((s) => s.kids === rule)) ?? "out",
    theirs: more.filter((w) => /^(?:answer|inquiry|message)/.test(w.key)).map((w) => w.text),
  });
  return { ok: true, drafted: true, post, flags, noted: notes.every((n) => n.status === "fulfilled" && n.value) };
}

export const POST = defineRoute({
  route: ROUTE,
  auth: "admin",
  schema,
  rateLimit: { max: 20, windowMs: 60_000 },
  failure: { status: 502, error: FAILED },
  tags: (data) => ({ model: aiModel(), kind: data.kind }),
  run: async (data) => {
    if (!aiEnabled()) return { ok: true, drafted: false };
    if (data.kind === "project") return draftFromProject(data);

    if (data.kind === "journal") {
      const raw = await generateText({
        system: JOURNAL_PROMPT,
        prompt: [
          `Post type: ${data.postType || "your choice"}`,
          "Topic / brief:",
          '"""',
          data.topic,
          '"""',
          "",
          "Write the journal post now.",
        ].join("\n"),
        maxTokens: 2000,
        temperature: 0.7,
      });
      if (!raw) return { ok: true, drafted: false };
      const post = postIn(raw, data.topic);
      return post ? { ok: true, drafted: true, post } : unreadable(data.kind);
    }

    // Resolve the live copy server-side (pages the site shows only).
    const subject = data.kind === "service" ? await getService(data.slug) : await getPortfolio(data.slug);
    if (!subject) return { ok: true, drafted: false };

    const current = subject as {
      title?: string;
      tagline?: string;
      description?: string;
      intro?: string[];
    };
    const prompt = [
      `Subject: ${current.title ?? data.slug} (${data.kind} page)`,
      data.angle?.trim() ? `Angle / emphasis: ${data.angle.trim()}` : "",
      "",
      "Current copy:",
      `- Tagline: ${current.tagline || "(none)"}`,
      `- Description: ${current.description || "(none)"}`,
      `- Intro: ${current.intro?.length ? current.intro.join("\n\n") : "(none)"}`,
      "",
      MODE_INSTRUCTION[data.mode],
      "",
      "Write the improved copy now.",
    ]
      .filter(Boolean)
      .join("\n");

    const raw = await generateText({
      system: PAGE_PROMPT,
      prompt,
      maxTokens: 1200,
      temperature: data.mode === "tighten" ? 0.4 : 0.7,
    });
    if (!raw) return { ok: true, drafted: false };

    const valid = copySchema.safeParse(extractJsonObject(raw));
    if (!valid.success || (!valid.data.tagline.trim() && !valid.data.description.trim())) {
      return unreadable(data.kind);
    }
    return { ok: true, drafted: true, copy: valid.data };
  },
});
