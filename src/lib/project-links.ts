import { getQuestionnaire } from "@/lib/questionnaires";
import { documentType } from "@/lib/labels";
import { studioToday } from "@/lib/field-format";
import { fileHref } from "@/lib/uploads";
import type { ClientDocumentEntry, ClientRecordSafe } from "@/lib/clients";

// The one builder for every link that belongs to a project: the portal page,
// the prefilled questionnaire or inquiry, and the typed links Julian adds
// (proposal, contract, invoice, highlights, gallery). The admin page, the
// portal page and the email tokens all read from here, so a link is built the
// same way wherever it shows up. A stored file among the typed links opens
// through the file route (fileHref), never at its private address. Also the
// rule that takes a project's form key off its links (withoutFormKey), for
// an email that goes to anyone beside the couple.

// The link of one kind to hand a client: the newest entry of that kind. For
// invoices, the newest one that isn't paid yet. A kind only Julian adds never
// resolves to something a client uploaded under that name; `fromOwner` asks
// for Julian's own entry of a kind both may add (the timeline he sends).
export function projectLink(
  record: { documents?: ClientDocumentEntry[] },
  type: string,
  { fromOwner = false }: { fromOwner?: boolean } = {},
): ClientDocumentEntry | undefined {
  const ownerOnly = fromOwner || documentType(type)?.addedBy === "owner";
  return (record.documents ?? [])
    .filter(
      (d) =>
        d.type === type &&
        !(ownerOnly && d.uploadedBy === "client") &&
        (type !== "invoice" || !d.paidAt),
    )
    .at(-1);
}

// The invoice a client is asked to pay next, of Julian's unpaid invoices: the
// one overdue longest, else the first added with no due day (due on receipt,
// like a retainer), else the one due first. Both next steps (the client's
// retainer too), the portal and the email tokens read the same one, so the
// contract email, a reminder and the portal name the invoice the step said
// was due. `today` is the studio's calendar day.
export function openInvoice<D extends { type?: string; uploadedBy?: string; dueAt?: string; paidAt?: string }>(
  record: { documents?: D[] },
  today: string,
): D | undefined {
  const unpaid = (record.documents ?? []).filter(
    (d) => d.type === "invoice" && d.uploadedBy !== "client" && !d.paidAt,
  );
  const isDay = (d: D) => /^\d{4}-\d{2}-\d{2}$/.test(d.dueAt ?? "");
  const dated = unpaid.filter(isDay).sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? ""));
  const overdue = dated.find((d) => (d.dueAt ?? "") < today);
  return overdue ?? unpaid.find((d) => !isDay(d)) ?? dated[0];
}

// The call that plans the shoot once the questionnaire is in: the wedding
// timeline call for a wedding or its film, the planning call for every other
// service. The client's next step offers this one, and the questionnaire's
// thank-you page offers it first.
const TIMELINE_CALL_SERVICES = new Set(["weddings", "wedding-films"]);

export function planningCallFor<C extends { label: string; url: string }>(
  service: string | undefined,
  calls: { planningCall: C; weddingTimelineCall: C },
): C & { kind: "timeline" | "planning" } {
  return TIMELINE_CALL_SERVICES.has(service ?? "")
    ? { ...calls.weddingTimelineCall, kind: "timeline" }
    : { ...calls.planningCall, kind: "planning" };
}

// The calls the questionnaire's thank-you page offers, in order: the one
// above first, then for a wedding or its film the general planning call, and
// for a wedding the venue walkthrough.
export function thankYouCalls<C extends { label: string; url: string }>(
  service: string | undefined,
  calls: { planningCall: C; weddingTimelineCall: C; venueWalkthrough: C },
): C[] {
  const first = planningCallFor(service, calls);
  if (first.kind === "planning") return [calls.planningCall];
  return service === "weddings"
    ? [calls.weddingTimelineCall, calls.planningCall, calls.venueWalkthrough]
    : [calls.weddingTimelineCall, calls.planningCall];
}

// Text or HTML with this project's form key taken off every link that
// carries it (`key=<key>`, wherever it stands among the link's parameters,
// `&` or HTML's `&amp;` between them), so the forms open empty for whoever
// follows them. Links with another key, or with none, are left as they are.
// Without a key, the text is unchanged.
export function withoutFormKey(text: string, key: string | undefined): string {
  if (!key) return text;
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // "?key=K&a=b" → "?a=b"; "?a=b&key=K&c=d" → "?a=b&c=d"; "?a=b&key=K" →
  // "?a=b"; "?key=K" → ""; the same with "&amp;" for "&".
  return text.replace(
    new RegExp(`(\\?|&amp;|&)key=${escaped}(?![\\w-])(&amp;|&)?`, "g"),
    (_, sep: string, next?: string) => (next ? sep : ""),
  );
}

export type ProjectLinks = {
  portalUrl: string;
  // Set when the service has a planning questionnaire. With the project's
  // form key (src/lib/form-key.ts), the form opens with what's known about the
  // client filled in, read on the server; the address carries only the
  // project and the key.
  questionnaireUrl?: string;
  // The same form without the key, which opens it empty: for anything that
  // leaves the site other than to the client (the AI drafter's prompt).
  questionnaireBareUrl?: string;
  // Set while the project has no service yet: the inquiry sets it on submit.
  inquireUrl?: string;
  proposalUrl?: string;
  contractUrl?: string;
  invoiceUrl?: string;
  highlightsUrl?: string;
  galleryUrl?: string;
  timelineUrl?: string;
};

// `origin` is the site's address for links that leave the app (emails, a link
// Julian copies); pass "" for links followed inside it. `formKey` is the
// project's form key (server callers pass formKey(record.id)), so the forms
// open with what's known; without it they open empty.
export function projectLinks(record: ClientRecordSafe, origin: string, opts: { formKey?: string } = {}): ProjectLinks {
  // The form attaches its submission to THIS project (not a fresh email and
  // service match); the key lets it open with what's already known.
  const bare = new URLSearchParams({ project: record.id });
  const keyed = new URLSearchParams(bare);
  if (opts.formKey) keyed.set("key", opts.formKey);

  let questionnaireUrl: string | undefined;
  let questionnaireBareUrl: string | undefined;
  if (record.serviceType && getQuestionnaire(record.serviceType)) {
    const form = `${origin}/questionnaire/${record.serviceType}`;
    questionnaireUrl = `${form}?${keyed.toString()}`;
    questionnaireBareUrl = `${form}?${bare.toString()}`;
  }

  // A typed link as a client follows it: a stored file through the file route,
  // with `origin` in front for an email, anything else as it is.
  const href = (url?: string) => (url ? fileHref(record.id, url, origin) : undefined);

  return {
    portalUrl: `${origin}/portal/projects/${record.id}`,
    questionnaireUrl,
    questionnaireBareUrl,
    inquireUrl: record.serviceType
      ? undefined
      : `${origin}/inquire?${keyed.toString()}`,
    proposalUrl: href(projectLink(record, "proposal")?.url),
    contractUrl: href(projectLink(record, "contract")?.url),
    invoiceUrl: href(openInvoice(record, studioToday())?.url),
    highlightsUrl: href(projectLink(record, "highlights")?.url),
    galleryUrl: href(projectLink(record, "gallery")?.url),
    timelineUrl: href(projectLink(record, "timeline", { fromOwner: true })?.url),
  };
}
