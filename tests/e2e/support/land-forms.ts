// Runs the forms' captures and Accept on held answers (src/lib/clients.ts),
// what a questionnaire opens with (src/lib/form-key.ts) and the surprise check
// (src/lib/bookings-store.ts), the links a thank-you gets, what an email says
// before the questionnaire's, and what the owner's alert and an email draft are
// told of a project's date, over projects given as JSON, with an in-memory
// table answering what they ask of the store: a read or a write that fails,
// and a project that changes at one moment, can't be tried on the test store,
// and the rest is quicker to try here. Prints each step's answer, how many
// projects each check was asked about, the plan PDFs drawn, and the table as
// it ends. Run with node --import tsx.

import { registerHooks } from "node:module";
import type { upsertClientFromInquiry } from "../../../src/lib/clients";
import type { FormOpening } from "../../../src/lib/form-key";
import type { Answers } from "../../../src/lib/questionnaire-merge";
import { chosen, matches, reply, type Row } from "./store-rows";

type InquiryInput = Parameters<typeof upsertClientFromInquiry>[0];

type Trust = { keyFor?: string; sessionEmail?: string };
export type Step =
  | { form: "inquiry"; input: Row; bundle?: string }
  // A questionnaire as posted. `pdf` is its plan PDF's name and address, for
  // one that has a plan; drawn again, the address ends in "-2", "-3".
  // `checked` holds it to the form's own questions.
  | {
      form: "questionnaire";
      input: {
        name?: string;
        email: string;
        service: string;
        answers: Answers;
        projectId?: string;
        trust?: Trust;
        changed?: string[];
        opened?: { ids: string[]; seen: string };
        pdf?: { label: string; url: string };
        checked?: boolean;
      };
    }
  // A questionnaire opened with a project's link, with its key or not, by
  // someone signed in to the portal or not. The answer is what the page gets.
  | { form: "open"; as: string; service: string; projectId: string; link?: boolean; session?: string }
  // One opened before (`as`), sent with some answers changed, a blank one
  // cleared: what the form posts, and what the route makes of it. `session`
  // is the sign-in as it's sent. `before` are the questions changed in an
  // earlier send that may have arrived, which the form still says it changed,
  // and `draft` what an earlier visit's form showed, still in the boxes.
  | {
      form: "send";
      as: string;
      edits: Answers;
      session?: string;
      before?: string[];
      draft?: Answers;
      pdf?: { label: string; url: string };
    }
  // An edit of Julian's on the first project.
  | { form: "edit"; set: Row }
  // Accept on the set a project holds, onto it or another session. `pdf` is
  // the new plan's, none when it can't be made.
  | { form: "accept"; id: string; target?: string; pdf?: { label: string; url: string } }
  // What the held panel says accepting that set changes, there or on another
  // session (heldChangesOn).
  | { form: "panel"; id: string; target?: string }
  // What a form's alert says of the date it gave (formDateLine), its answers
  // going on the project's thread or, with `straight`, to the client.
  | { form: "alert"; id: string; date?: string; straight?: boolean }
  // The project as an email draft is told it (projectFacts).
  | { form: "facts"; id: string; session?: boolean }
  // The keyed links the thank-you gets after a send trusted under `email`,
  // `session` signed in: the address's open projects of these services, or
  // with `on` its booking's other sessions.
  | { form: "links"; email: string; session?: string; services?: readonly string[]; on?: { bookingId: string; sessionId: string; service: string } }
  // What the inquiry form opens with from a project's link (knownDetails).
  | { form: "known"; id: string }
  // What an email to the couple says before the questionnaire's link, and
  // whether its outfit tips are a surprise's own (emailTokens).
  | { form: "asks"; id: string };
export type LandForms = {
  rows: Row[];
  // The store's first reads of the surprise check that fail.
  failing?: number;
  // The forms' first reads of a project by its id that fail.
  unread?: number;
  // The first whole reads of one project (getClientFull) that fail.
  unopened?: number;
  // The first writes made only while a project is as it was read that fail.
  unwritten?: number;
  // The store's functions and tables that always fail, by name, and the
  // tables that never answer.
  broken?: string[];
  stuck?: string[];
  // What changes on the first project just before each of those writes.
  meanwhile?: Row[];
  // What changes on the first project once a held set is claimed, and the
  // reads of its answers alone that fail after that.
  claimed?: Row;
  unanswered?: number;
  // The bookings there are, by the store's columns (contract_url,
  // contract_added_at, package_name and payments among them): a session's
  // bundle_id names one.
  bookings?: ({ id: string; label: string } & Row)[];
  submits: Step[];
};

async function main() {
  // The package only Next resolves; there, it keeps a module off the client.
  registerHooks({
    resolve: (name, context, next) => next(name === "server-only" ? "next/dist/compiled/server-only/empty" : name, context),
  });
  process.env.SUPABASE_URL = "http://store.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "none";
  process.env.AUTH_SECRET = "none";
  // The site's own file store, by its token's shape: nothing is sent to it.
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_none_none";
  const {
    rows,
    failing = 0,
    unread = 0,
    unopened = 0,
    unwritten = 0,
    broken = [],
    stuck = [],
    meanwhile = [],
    claimed,
    unanswered = 0,
    bookings = [],
    submits,
  }: LandForms = JSON.parse(process.argv[2]);
  const down = () => reply({ code: "XX000", message: "down" }, 500);
  let left = failing;
  let unreadLeft = unread;
  let unopenedLeft = unopened;
  let unwrittenLeft = unwritten;
  // Counted from the claim on.
  let unansweredLeft = 0;
  // Every write is at its own moment, as the store's are.
  let writes = 0;
  const stamp = () => new Date().toISOString().replace("Z", `${String(++writes).padStart(3, "0")}Z`);
  globalThis.fetch = async (input, init) => {
    const { pathname, searchParams } = new URL(String(input));
    const table = pathname.split("/").at(-1);
    const body = init?.body ? (JSON.parse(String(init.body)) as Row) : {};
    const one = String(new Headers(init?.headers).get("accept")).includes("vnd.pgrst.object");
    if (broken.includes(table ?? "")) return down();
    if (stuck.includes(table ?? "")) return new Promise<Response>(() => {});
    if (table === "hold_answers") {
      const row = rows.find((r) => r.id === body.p_id)!;
      const replaced = row.questionnaire_pending_pdf ?? null;
      Object.assign(row, {
        questionnaire_pending: body.p_snapshot,
        questionnaire_pending_at: new Date().toISOString(),
        questionnaire_pending_service: body.p_service,
        questionnaire_pending_pdf: body.p_pdf,
        updated_at: stamp(),
      });
      return reply([{ replaced_pdf: replaced }]);
    }
    if (table === "take_held_answers") {
      const row = rows.find((r) => r.id === body.p_id && r.questionnaire_pending_at === body.p_at);
      if (!row) return reply([]);
      const held = {
        snapshot: row.questionnaire_pending,
        service: row.questionnaire_pending_service,
        pdf: row.questionnaire_pending_pdf,
      };
      for (const column of ["", "_service", "_at", "_pdf"]) row[`questionnaire_pending${column}`] = null;
      row.updated_at = stamp();
      if (claimed) Object.assign(rows[0], claimed, { updated_at: stamp() });
      unansweredLeft = unanswered;
      return reply([held]);
    }
    if (table === "add_activity" || table === "set_status") {
      const row = rows.find((r) => r.id === body.p_id)!;
      if (table === "set_status" && (row.status ?? null) !== body.p_from) return reply(false);
      Object.assign(row, {
        ...(table === "set_status" ? { status: body.p_to } : {}),
        status_history: [...((row.status_history as Row[] | undefined) ?? []), body.p_entry],
        updated_at: stamp(),
      });
      return reply(true);
    }
    if (table === "add_document") {
      const row = rows.find((r) => r.id === body.p_id)!;
      row.documents = [...((row.documents as Row[] | undefined) ?? []), body.p_doc];
      row.updated_at = stamp();
      return reply(null);
    }
    if (table === "bookings") {
      const found = bookings.filter((b) => matches(b, searchParams)).map((b) => chosen(b, searchParams.get("select")));
      return reply(one ? found[0] : found);
    }
    // No other table.
    if (table !== "client_records") return reply([]);
    if (init?.method === "POST") rows.push({ id: `00000000-0000-4000-8000-0000000000${90 + rows.length}`, ...body });
    // What the surprise check reads, and nothing else does.
    const select = searchParams.get("select");
    const checking = select?.includes("statusHistory:status_history") && !select.includes("email");
    if (checking && left-- > 0) return down();
    const formRead = searchParams.has("id") && /^id,email,client_name,.*guest_count/.test((select ?? "").replace(/\s/g, ""));
    if (formRead && unreadLeft-- > 0) return down();
    const whole = searchParams.has("id") && !!select?.includes("inquiryMessage:inquiry_message");
    if (whole && unopenedLeft-- > 0) return down();
    if (select?.startsWith("questionnaire_snapshot,") && unansweredLeft-- > 0) return down();
    if (init?.method === "PATCH" && searchParams.has("updated_at")) {
      if (meanwhile.length) Object.assign(rows[0], meanwhile.shift(), { updated_at: stamp() });
      if (unwrittenLeft-- > 0) return down();
    }
    if (body.updated_at) body.updated_at = stamp();
    const found = init?.method === "POST" ? rows.slice(-1) : rows.filter((r) => matches(r, searchParams));
    if (init?.method === "PATCH") for (const row of found) Object.assign(row, body);
    const out = found.map((r) => chosen(r, select));
    return reply(one ? out[0] : out);
  };

  const clients = await import("../../../src/lib/clients");
  const forms = await import("../../../src/lib/form-key");
  const { answersProblem, postedProblem } = await import("../../../src/lib/form-body");
  const { bookingOf, getBooking, surprisesAmong } = await import("../../../src/lib/bookings-store");
  const { bundleById } = await import("../../../src/lib/bundles");
  const { changedAnswers, isBlankAnswer } = await import("../../../src/lib/questionnaire-merge");
  const { postedAnswers } = await import("../../../src/components/forms/questionnaire/saved-answers");
  const { getQuestionnaire } = await import("../../../src/lib/questionnaires");
  const answers: unknown[] = [];
  const asked: number[] = [];
  const drawn: { url: string; read: Answers }[] = [];
  const openings = new Map<string, FormOpening & { service: string; projectId: string }>();

  const findBooking = async (id: string) => bookings.find((b) => b.id === id) ?? null;
  const surprises = (ids: readonly string[]) => {
    if (ids.length) asked.push(ids.length);
    return surprisesAmong(ids, "test");
  };
  const formOf = forms.heldForm;
  const sessionPackage = (id: string) => forms.sessionPackage(id, "test");
  // A step's plan PDF, noted as it's drawn.
  const drawing = (pdf: { label: string; url: string } | undefined) => {
    let times = 0;
    return async (read: Answers) => {
      if (!pdf) return undefined;
      const url = times++ ? pdf.url.replace(/(\.pdf)?$/, `-${times}$1`) : pdf.url;
      drawn.push({ url, read });
      return { ...pdf, url };
    };
  };
  const send = async (input: Extract<Step, { form: "questionnaire" }>["input"], booking?: FormOpening["booking"]) => {
    const { name, email, service, answers: posted, projectId, trust, changed, opened, pdf, checked } = input;
    const form = formOf(service, !!booking)!;
    const shownBy = booking ? forms.bookingFormAnswers(posted, booking) : posted;
    return clients.attachQuestionnaire({
      name,
      email,
      service,
      projectId,
      trust,
      sent: { form, answers: posted, shownBy, booking, changed, opened },
      checks: {
        own: checked ? answersProblem(form, shownBy) : null,
        posted: checked ? postedProblem(form, posted) : null,
        joined: (read, stored) => (checked ? answersProblem(form, posted, read, stored) : null),
      },
      drawPlan: drawing(pdf),
      findBooking,
      sessionPackage,
      contractIn: (project) => forms.bookingContractIn(project, "test"),
      surprises,
    });
  };

  const run = async (step: Step): Promise<unknown> => {
    switch (step.form) {
      case "inquiry":
        return clients.upsertClientFromInquiry({
          ...step.input,
          bundle: bundleById(step.bundle),
          findBooking,
          surprises,
        } as unknown as InquiryInput);
      case "questionnaire":
        return send(step.input);
      case "open": {
        const { as, service, projectId, link, session } = step;
        const opening = await forms.openForm({
          questionnaire: getQuestionnaire(service)!,
          projectId,
          key: link ? forms.formKey(projectId) : undefined,
          sessionEmail: session,
        });
        openings.set(as, { ...opening, service, projectId });
        return opening;
      }
      case "send": {
        const { service, projectId, booking, key, details, earlier } = openings.get(step.as)!;
        const form = formOf(service, !!booking)!;
        const kept = earlier?.by === "link" ? earlier.kept : undefined;
        const base: Answers = {
          ...(earlier?.by === "signed-in" ? earlier.answers : details),
          ...(booking?.package ? { package: booking.package } : {}),
        };
        const from = earlier?.by === "short" ? { ...step.draft, package: "", ...base } : base;
        const state = { ...step.draft, ...base, ...step.edits };
        const posted = postedAnswers(form, state, kept);
        // What the route checks it as, which reads the project anew: a form
        // that opened short on a booking's session is the booking's there.
        const checkedAs = await forms.checkedAsBookingForm({ project: projectId, key, bookingForm: !!booking }, "test");
        const text = (id: string) => (typeof posted[id] === "string" ? (posted[id] as string) : "");
        return send(
          {
            name: text("fullName") || undefined,
            email: text("email"),
            service,
            answers: posted,
            projectId,
            trust: { keyFor: key ? projectId : undefined, sessionEmail: step.session },
            changed: [...new Set([...changedAnswers(form, from, state, kept), ...(step.before ?? [])])],
            ...(earlier?.by === "signed-in"
              ? { opened: { ids: Object.keys(base).filter((id) => !isBlankAnswer(base[id])), seen: earlier.seen } }
              : {}),
            pdf: step.pdf,
            checked: true,
          },
          checkedAs,
        );
      }
      case "edit":
        return void Object.assign(rows[0], step.set, { updated_at: stamp() });
      case "accept": {
        const at = String(rows.find((r) => r.id === step.id)?.questionnaire_pending_at);
        const draw = drawing(step.pdf);
        return clients.acceptHeldAnswers(step.id, at, {
          target: step.target,
          findBooking,
          formFor: formOf,
          sessionPackage,
          drawPlan: (_service, read) => draw(read),
        });
      }
      case "panel": {
        const holder = (await clients.getClientFull(step.id))!;
        const booking = await getBooking(holder.bundleId, "test", { money: "owner" });
        const sessions = booking ? await clients.listBookingMembers(booking.id) : [];
        const onto = step.target ? await clients.getClientFull(step.target) : holder;
        return forms.heldChangesOn(holder, booking && { booking, sessions })(onto!);
      }
      case "alert": {
        const { formDateLine } = await import("../../../src/lib/email/notify");
        const people = { client: { email: "avery@example.com", name: "Avery Lane" } };
        const reply = { replyTo: "avery@example.com", via: step.straight ? "client" : "thread", people } as const;
        return { line: await formDateLine(step.id, step.date, Promise.resolve(reply), "test") };
      }
      case "facts": {
        const { projectFacts } = await import("../../../src/lib/ai/project-context");
        return projectFacts((await clients.getClientFull(step.id))!, "client", { session: step.session });
      }
      case "links": {
        const { email, session: sessionEmail, services = [], on } = step;
        return on
          ? forms.keyedBookingSessions({ ...on, email, sessionEmail }, "test")
          : forms.keyedOpenProjects({ email, sessionEmail, services }, "test");
      }
      case "known":
        return forms.knownDetails(step.id, forms.formKey(step.id), "test");
      case "asks": {
        const { emailTokens } = await import("../../../src/lib/email/email-tokens");
        const { UNREAD } = await import("../../../src/lib/date-check");
        const record = (await clients.getClientFull(step.id))!;
        const booking = await bookingOf(record, "test");
        const of = await emailTokens(record, "https://site.example", { sent: new Map(), booking, date: UNREAD });
        return { nudge: of.questionnaireNudge, lead: of.questionnaireLead, ask: of.questionnaireAsk, wear: of.whatToWear };
      }
    }
  };
  for (const step of submits) {
    answers.push(await run(step).catch((err: unknown) => ({ threw: String((err as Error)?.message ?? err) })));
  }
  process.stdout.write(JSON.stringify({ answers, asked, drawn, rows }));
}

void main();
