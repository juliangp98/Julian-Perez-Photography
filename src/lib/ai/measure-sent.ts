// What an email of Julian's teaches the drafter, worked out once, as its row
// is recorded: the sentences that are his own, and how much of an AI draft is
// still in it. It's compared with what it could have started from then,
// since a template's wording changes later and a project keeps only its
// latest drafts. Who it went to is read when the drafter reads it
// (listOwnerWriting in src/lib/messages.ts), since a row can move to another
// project or gain a recipient. Server-only.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import { ownWords, type OwnWords, type Starts } from "@/lib/ai/own-words";
import { readKeptDrafts } from "@/lib/clients";
import { getSiteSettings } from "@/lib/content";
import { EMAIL_TEMPLATES, FILM_NEXT, QUESTIONNAIRE_LEAD, QUESTIONNAIRE_NUDGE } from "@/lib/email/email-pipeline";
import { FOR_WHOLE_BOOKING, LINK_WORDS } from "@/lib/labels";
import { settleOrThrow } from "@/lib/settle-within";

// The most a send waits for this once its row is in.
const WAIT_MS = 3000;

export type SentToMeasure = {
  projectId: string;
  kind: string;
  bodyText?: string;
  template?: string;
  aiDrafted?: boolean;
};

// What the site itself writes into any template.
const SITE_WORDS: Pick<Starts, "lines" | "linkWords"> = {
  lines: [...Object.values(QUESTIONNAIRE_NUDGE), ...Object.values(QUESTIONNAIRE_LEAD), FILM_NEXT, FOR_WHOLE_BOOKING],
  linkWords: Object.values(LINK_WORDS),
};
const ALL_TEMPLATES = EMAIL_TEMPLATES.map((t) => t.body);

// Null when it couldn't be worked out in time, which is reported.
export async function measureSent(m: SentToMeasure): Promise<OwnWords | null> {
  try {
    return await settleOrThrow(measure(m), WAIT_MS);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "ai/measure-sent", stage: "measure" }, level: "warning" });
    return null;
  }
}

async function measure(m: SentToMeasure): Promise<OwnWords | null> {
  const [drafts, settings] = await Promise.all([readKeptDrafts(m.projectId), getSiteSettings()]);
  if (!drafts) return null;
  const composed = m.kind === "compose";
  const template = m.template ? EMAIL_TEMPLATES.find((t) => t.id === m.template)?.body : undefined;
  return ownWords(m.bodyText ?? "", {
    template,
    // Compose says which template and whether an AI draft it started from. An
    // email from Gmail, or a template the code no longer has, could be any.
    templates: template || (composed && !m.template) ? undefined : ALL_TEMPLATES,
    drafts: composed && !m.aiDrafted ? undefined : drafts,
    aiDrafted: m.aiDrafted,
    ...SITE_WORDS,
    lines: [
      ...(SITE_WORDS.lines ?? []),
      ...Object.values(settings.paymentInstructions ?? {}).filter((l): l is string => !!l),
    ],
  });
}

// The same for an email that was never measured (from before it was, or when
// it couldn't be), as well as its text alone says: against every template,
// with no draft to compare.
export function unmeasuredWords(bodyText: string): string {
  return ownWords(bodyText, { templates: ALL_TEMPLATES, ...SITE_WORDS }).ownText;
}
