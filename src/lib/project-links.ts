import { getQuestionnaire } from "@/lib/questionnaires";
import { documentType, LINK_WORDS, linkWordsFor, planningCallWords } from "@/lib/labels";
import { studioToday } from "@/lib/field-format";
import { fileHref, fileKey, isPrivateBlobUrl } from "@/lib/uploads";
import { SITE_URL } from "@/lib/site-settings-data";
import type { BookingMoney } from "@/lib/bookings";
import type { ClientDocumentEntry, ClientRecordSafe } from "@/lib/clients";

// The one builder for every link that belongs to a project: the portal page,
// the prefilled questionnaire or inquiry, and the typed links Julian adds
// (proposal, contract, invoice, highlights, gallery, films). The admin page, the
// portal page and the email tokens all read from here, so a link is built the
// same way wherever it shows up. A stored file among the typed links opens
// through the file route (fileHref), never at its private address. Also the
// rule that takes a project's form key off its links (withoutFormKey), for
// an email that goes to anyone beside the couple, and which links on a
// thread or in a plan are the site's own (siteLinkWords), named by their
// words with no host beside them, a booking's own among them (bookingLinks).

// The link of one kind to hand a client: the newest entry of that kind. For
// invoices, the newest one that isn't paid yet. A kind only Julian adds never
// resolves to something a client uploaded under that name; `fromOwner` asks
// for Julian's own entry of a kind both may add (the timeline he sends).
export function projectLink<D extends { type?: string; uploadedBy?: string; paidAt?: string }>(
  record: { documents?: D[] },
  type: string,
  { fromOwner = false }: { fromOwner?: boolean } = {},
): D | undefined {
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
  highlightFilmUrl?: string;
  // Every full film Julian added, in the order he added them, each by the
  // name he gave it: one email carries them all.
  films: { label?: string; url: string }[];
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
    highlightFilmUrl: href(projectLink(record, "highlight-film")?.url),
    films: (record.documents ?? [])
      .filter((d) => d.type === "film" && d.uploadedBy !== "client" && d.url)
      .map((d) => ({ label: d.label, url: fileHref(record.id, d.url, origin) })),
    timelineUrl: href(projectLink(record, "timeline", { fromOwner: true })?.url),
  };
}

// ── The site's own links ──

// A Studio link a project's mail may carry, matched by its exact address,
// and the words it reads as.
export type StudioLink = { href: string; words: string };

type StudioCall = { label: string; url: string };

// The Studio's links a project's mail carries (src/lib/email/email-tokens.ts
// fills them): the discovery call, the call that plans the shoot, the
// questionnaire's thank-you calls by their Studio labels, the review page
// and the sample gallery (`sampleGallery`, sampleGalleryFor's answer).
// Where two share an address, the first one's words stand.
export function studioLinks(
  settings: {
    calls: { discoveryCall: StudioCall; planningCall: StudioCall; weddingTimelineCall: StudioCall; venueWalkthrough: StudioCall };
    googleProfileUrl?: string;
  },
  serviceType: string | undefined,
  sampleGallery?: string,
): StudioLink[] {
  const planning = planningCallFor(serviceType, settings.calls);
  return [
    { href: settings.calls.discoveryCall.url, words: LINK_WORDS["discovery-call"] },
    { href: planning.url, words: planningCallWords(planning.kind) },
    ...thankYouCalls(serviceType, settings.calls).map((call) => ({ href: call.url, words: call.label })),
    { href: settings.googleProfileUrl ?? "", words: LINK_WORDS.review },
    { href: sampleGallery ?? "", words: LINK_WORDS["sample-gallery"] },
  ]
    // A call whose address was cleared in Studio reads as null.
    .map((link) => ({ href: (link.href ?? "").trim(), words: link.words }))
    .filter((link) => /^https?:\/\/\S/i.test(link.href) && link.words);
}

// The links of a booking's own contract and payments, as siteLinkWords'
// `bookingLinks` takes them, in the words the templates give a contract and
// an invoice. With no contract link on the booking, its contract is Julian's
// own on `holder`, the session that puts it in (`holderId` in bookingPaper,
// src/lib/bookings.ts): a stored file there is held by its path through the
// file route, which only that session's own words would know otherwise.
export function bookingLinks(
  money: Pick<BookingMoney, "contractUrl" | "payments"> | undefined,
  holder?: { id: string; documents?: { type?: string; uploadedBy?: string; url?: string }[] },
): StudioLink[] {
  const held = holder && projectLink(holder, "contract")?.url;
  const contract = money?.contractUrl ?? (holder && held ? fileHref(holder.id, held) : undefined);
  return [
    ...(contract ? [{ href: contract.trim(), words: LINK_WORDS.contract }] : []),
    ...(money?.payments ?? []).flatMap((p) => (p.url ? [{ href: p.url.trim(), words: LINK_WORDS.invoice }] : [])),
  ];
}

// The host a site path counts on: SITE_URL's, and each origin given (the
// request's), with its port.
function hostOfOrigin(origin: string): string | undefined {
  try {
    return new URL(origin).host.toLowerCase();
  } catch {
    return undefined;
  }
}

// A site link's words for this project, as the thread, the plan and the
// alerts name it (RichText, textNodes): the portal page, and on a booking's
// session (`booking`, the id of the booking it's in, which the caller read)
// that booking's page in the portal too, the questionnaire (its path and
// this project, whatever key it carries, an older one included), the
// inquiry, the page to book (/book), every document through the file route
// by its kind's words (LINK_WORDS, else its own label; a paid invoice
// included), and the Studio's links (`studio`, studioLinks), any link Julian
// added at an outside address and the booking's own (`bookingLinks`, for a
// reader who may see them) by that exact address. A site path
// counts only on SITE_URL's host or one of `origins` (the request's own): on
// any other host (a preview, a copy), and for another project's or booking's
// link or a document no longer on the project, the answer is undefined, so
// the link reads its host.
export function siteLinkWords(
  record: { id: string; documents?: ClientDocumentEntry[] },
  origins: readonly string[],
  studio: readonly StudioLink[] = [],
  { booking, bookingLinks = [] }: { booking?: string; bookingLinks?: readonly StudioLink[] } = {},
): (href: string) => string | undefined {
  const hosts = new Set(
    [SITE_URL, ...origins].map(hostOfOrigin).filter((host): host is string => !!host),
  );
  const exact = new Map<string, string>();
  const files = new Map<string, string>();
  for (const link of studio) if (!exact.has(link.href)) exact.set(link.href, link.words);
  for (const doc of record.documents ?? []) {
    const words = linkWordsFor(doc.type) ?? doc.label?.trim();
    if (!doc.url || !words) continue;
    if (isPrivateBlobUrl(doc.url)) {
      const path = `/files/${record.id}/${fileKey(doc.url)}`;
      if (!files.has(path)) files.set(path, words);
    } else if (doc.uploadedBy !== "client" && !exact.has(doc.url.trim())) {
      // An outside address counts only as Julian added it.
      exact.set(doc.url.trim(), words);
    }
  }
  for (const link of bookingLinks) {
    const held = link.href.startsWith("/files/") ? files : exact;
    if (!held.has(link.href)) held.set(link.href, link.words);
  }
  return (href) => {
    const h = href.trim();
    const known = exact.get(h);
    if (known) return known;
    let u: URL;
    try {
      u = new URL(h);
    } catch {
      return undefined;
    }
    if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return undefined;
    if (!hosts.has(u.host.toLowerCase())) return undefined;
    const path = u.pathname.replace(/\/+$/, "") || "/";
    const forThis = u.searchParams.get("project") === record.id;
    if (path === `/portal/projects/${record.id}`) return LINK_WORDS.portal;
    if (booking && path === `/portal/bookings/${booking}`) return LINK_WORDS.portal;
    if (/^\/questionnaire\/[^/]+$/.test(path) && forThis) return LINK_WORDS.questionnaire;
    if (path === "/inquire" && (forThis || !u.search)) return LINK_WORDS.inquire;
    if (path === "/book" && !u.search) return LINK_WORDS.booking;
    return files.get(path);
  };
}
