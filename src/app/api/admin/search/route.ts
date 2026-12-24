// POST /api/admin/search: owner-only, read-only. The model turns a plain-English
// query into a structured filter applied to the client list server-side; matches
// carry the fields the board already shows, never the owner's notes. A name or
// address fragment matches the client, the partner and the Cc list.

export const runtime = "nodejs";

import { daysUntil, eventMonthYear, formatEventDate, studioToday } from "@/lib/field-format";
import { z } from "zod";
import { apiError, defineRoute } from "@/lib/api-route";
import { listClients } from "@/lib/clients";
import { isDelivered } from "@/lib/deliveries";
import { generateText, aiEnabled, aiModel, extractJsonObject } from "@/lib/ai/ai";
import { projectDisplayName } from "@/lib/project-name";
import { projectLink } from "@/lib/project-links";
import {
  CLIENT_STATUS_FLOW,
  CLIENT_STATUS_TERMINAL,
} from "@/lib/client-status";
import { statusTitle } from "@/lib/labels";
import { services } from "@/lib/services-data";

const schema = z.object({
  query: z.string().min(1).max(400),
});

const specSchema = z.object({
  statuses: z.array(z.string()).max(14).nullish(),
  service: z.string().max(100).nullish(),
  text: z.string().max(200).nullish(),
  eventMonth: z.number().int().min(1).max(12).nullish(),
  eventYear: z.number().int().min(2000).max(2100).nullish(),
  upcomingDays: z.number().int().min(0).max(3650).nullish(),
  delivered: z.boolean().nullish(),
  hasGallery: z.boolean().nullish(),
  missingQuestionnaire: z.boolean().nullish(),
  summary: z.string().max(300).default(""),
});
type Spec = z.infer<typeof specSchema>;

const SYSTEM_PROMPT = [
  "You convert a photographer's natural-language search over his client projects into a structured filter. Output ONLY JSON: no prose, no code fence.",
  "",
  "Use only the fields the query implies; set the rest to null:",
  "- statuses: array of pipeline status slugs to include. Map phrases like 'not booked yet' / 'no contract yet' / 'still a lead' to the appropriate set of EARLIER pipeline statuses (everything before that milestone).",
  "- service: one service slug.",
  "- text: a free-text name/email fragment to match on.",
  "- eventMonth (1-12) and eventYear: for month/season mentions. Resolve relative terms using today's date; for a bare month already past this year, assume next year.",
  "- upcomingDays: for 'upcoming', 'this week', 'this month', 'soon'.",
  "- delivered (boolean): true for 'delivered' / 'everything handed over', false for 'not delivered yet' / 'still owed photos or a film'.",
  "- hasGallery (boolean): true for 'has a gallery', false for 'no gallery yet'. It says nothing about a film.",
  "- missingQuestionnaire (boolean): true for \"hasn't filled the questionnaire\".",
  "- summary: a short plain-English description of how you interpreted the query.",
  "",
  'Return ONLY: { "statuses": []|null, "service": ""|null, "text": ""|null, "eventMonth": n|null, "eventYear": n|null, "upcomingDays": n|null, "delivered": true|false|null, "hasGallery": true|false|null, "missingQuestionnaire": true|false|null, "summary": "" }',
].join("\n");

function applySpec(
  clients: Awaited<ReturnType<typeof listClients>>,
  spec: Spec,
) {
  const text = spec.text?.trim().toLowerCase();
  const statuses = spec.statuses?.length ? new Set(spec.statuses) : null;
  return clients.filter((r) => {
    if (statuses && !statuses.has(r.status ?? "")) return false;
    if (spec.service && r.serviceType !== spec.service) return false;
    if (text) {
      const hay = [r.clientName, r.email, r.partnerName, r.partnerEmail, ...(r.ccEmails ?? []), projectDisplayName(r)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!hay.includes(text)) return false;
    }
    if (spec.eventMonth != null || spec.eventYear != null) {
      const ep = eventMonthYear(r.eventDate);
      if (!ep) return false;
      if (spec.eventMonth != null && ep.month !== spec.eventMonth) return false;
      if (spec.eventYear != null && ep.year !== spec.eventYear) return false;
    }
    if (spec.upcomingDays != null) {
      const d = daysUntil(r.eventDate);
      if (d == null || d < 0 || d > spec.upcomingDays) return false;
    }
    if (spec.delivered != null && isDelivered(r) !== spec.delivered) return false;
    if (spec.hasGallery != null) {
      if (!!projectLink(r, "gallery") !== spec.hasGallery) return false;
    }
    if (spec.missingQuestionnaire != null) {
      if (!r.questionnaireSnapshot?.trim() !== spec.missingQuestionnaire) {
        return false;
      }
    }
    return true;
  });
}

export const POST = defineRoute({
  route: "admin/search",
  auth: "admin",
  schema,
  rateLimit: { max: 30, windowMs: 60_000 },
  failure: { status: 502, error: "Couldn't search right now. Try again." },
  tags: () => ({ model: aiModel() }),
  run: async (data) => {
    if (!aiEnabled()) return { ok: true, searched: false, matches: [] };

    const clients = await listClients();
    // Nothing to search: skip the provider entirely.
    if (clients.length === 0) return { ok: true, searched: true, matches: [] };

    const today = studioToday();
    const prompt = [
      `Today: ${today}.`,
      `Valid statuses (pipeline order): ${[...CLIENT_STATUS_FLOW, ...CLIENT_STATUS_TERMINAL].join(", ")}`,
      `Valid services: ${services.map((s) => s.slug).join(", ")}`,
      `Query: "${data.query.trim()}"`,
    ].join("\n");

    const raw = await generateText({
      system: SYSTEM_PROMPT,
      prompt,
      maxTokens: 400,
      temperature: 0.2,
    });

    const valid = raw ? specSchema.safeParse(extractJsonObject(raw)) : null;
    if (!valid?.success) {
      return apiError(502, "Couldn't read that search. Try rephrasing.");
    }

    const matches = applySpec(clients, valid.data).map((r) => ({
      id: r.id,
      name: projectDisplayName(r),
      clientName: r.clientName ?? null,
      status: r.status ?? null,
      statusTitle: statusTitle(r.status) || null,
      serviceType: r.serviceType ?? null,
      eventDate: formatEventDate(r.eventDate, { month: "short" }) || null,
    }));

    return {
      ok: true,
      searched: true,
      summary: valid.data.summary,
      matches,
    };
  },
});
