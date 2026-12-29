"use client";

// "Contract and payments", the part of the booking panel where the owner
// keeps what covers a whole booking: its contract link, its payments, the
// plan they follow with the package, total and credit, how they'll pay, and
// the contracts and invoices still on its sessions, which can move up here. On
// a bundle's booking, the contract part also copies the details to paste into
// Square's contract.
// The client sees the contract, the payments, the package and the total on
// the booking page; the credit's note and what's left to pay show here alone.
//
// Each part posts to /api/admin/booking and says how it went in its own line
// (the route's words when it refuses), then refreshes the page. A form posts
// only the fields that changed, and one left alone follows the page
// (useSavedFields), so a form left open never undoes a change made since.
// Amounts are checked here before they're sent; links are checked by the
// route.
//
// The buttons in a row end with what they act on, for screen readers, so no
// two rows' buttons share a name.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { post, type Report } from "@/components/admin/booking-post";
import { useSavedFields } from "@/components/admin/use-saved-fields";
import Button from "@/components/ui/Button";
import CopyButton from "@/components/ui/CopyButton";
import FormStatus from "@/components/ui/FormStatus";
import { textLink } from "@/components/ui/tab-look";
import DateField, { halfTyped } from "@/components/ui/fields/DateField";
import Field, { helpId, inputClass, labelClass } from "@/components/ui/fields/Field";
import SelectField from "@/components/ui/fields/SelectField";
import TextField from "@/components/ui/fields/TextField";
import { retainerOf, totalLines } from "@/lib/booking-money";
import {
  BOOKING_PACKAGE_MAX,
  CREDIT_NOTE_MAX,
  PAYMENT_LABEL_MAX,
  type BookingMoney as Money,
  type BookingPayment,
} from "@/lib/bookings";
import { SOLO_HYBRID } from "@/lib/deliveries";
import { formatHumanDate, isoFromDate, STUDIO_TIME_ZONE } from "@/lib/field-format";
import { BOOKING_PLANS, invoiceState, PAYMENT_KINDS, PAYMENT_METHODS, paymentKindLabel } from "@/lib/labels";
import { formatDollars, parseDollars } from "@/lib/money";

// Julian's contract or invoice on one of the sessions, worked out on the
// page. `id` is absent on an entry older than entry ids, which can't move.
export type PanelPaper = {
  id?: string;
  projectId: string;
  // The session's name in the booking.
  session: string;
  type: "contract" | "invoice";
  label: string;
  href: string;
  // A file the site stored, which stays on its session.
  stored: boolean;
  dueAt?: string;
  paidAt?: string;
};

export type PanelMoney = {
  money: Money;
  // The bundle contract's Booking Details, filled from what's saved, and what
  // is still to fill in (bundleContract); only while its package is a bundle.
  // No text while there's nothing sure to copy, which the line explains.
  contract?: { text?: string; line: string };
  // The contract is in and the booking isn't confirmed, so a paid retainer
  // leads to the booking welcome.
  welcomeNext: boolean;
  // Each package a session holds, and a bundle's name when the sessions are
  // that bundle's and the booking's package doesn't name one.
  packages: string[];
  // How they'll pay on the session this page shows, and on every session,
  // "" where it isn't chosen.
  method: string;
  methods: string[];
  papers: PanelPaper[];
};

type Named = { id: string; label: string };

const headingClass = "text-base font-medium";
const dollars = (cents?: number) => (cents === undefined ? "" : formatDollars(cents));
// A cleared field is posted as null, which clears the saved value.
const orNull = (text: string) => text.trim() || null;
const focusOn = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());

// The names a list's buttons end with: one that repeats is numbered, past any
// number another name already ends with.
function numbered(names: string[]): string[] {
  const taken = new Set(names);
  const seen = new Set<string>();
  return names.map((name) => {
    if (!seen.has(name)) {
      seen.add(name);
      return name;
    }
    let n = 2;
    while (taken.has(`${name} ${n}`)) n++;
    taken.add(`${name} ${n}`);
    return `${name} ${n}`;
  });
}

// One part's actions: which is running, and the line for the last one.
function useActions() {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [last, setLast] = useState<(Report & { key: string }) | null>(null);

  // `typed` is false for a button that sends nothing anyone typed.
  async function act(key: string, body: Record<string, unknown>, done: string, typed = true): Promise<boolean> {
    setBusy(key);
    setLast(null);
    const out = await post(body, typed);
    setBusy("");
    if (!("ok" in out)) {
      setLast({ ...out, key });
      return false;
    }
    setLast({ state: "ok", text: done, key });
    router.refresh();
    return true;
  }

  // The line, or nothing: the last action's, or only the one named.
  const line = (key?: string) =>
    last && (key === undefined || last.key === key) ? (
      <FormStatus state={last.state} ok={last.text} error={last.text} />
    ) : null;

  return { busy, last, act, line, clear: () => setLast(null) };
}

function Contract({ booking, money, contract }: { booking: Named; money: Money; contract: PanelMoney["contract"] }) {
  const { busy, act, line } = useActions();
  const form = useSavedFields({ url: money.contractUrl ?? "" });
  const { url } = form.fields;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form.dirty || !url.trim()) return;
    if (await act("save", { action: "contract", bookingId: booking.id, url }, "Saved.")) {
      form.settle({ url }, { url: url.trim() });
    }
  }

  function remove() {
    if (!window.confirm(`Remove the contract from ${booking.label}? The client won't see it any more.`)) return;
    void act("remove", { action: "contract", bookingId: booking.id, url: null }, "Removed.", false);
  }

  return (
    <form onSubmit={save} noValidate aria-labelledby="booking-contract-heading" data-prints="" className="space-y-3">
      <h4 id="booking-contract-heading" className={headingClass}>
        Contract
      </h4>
      <TextField
        id="booking-contract"
        label="Contract link"
        type="url"
        value={url}
        onChange={(value) => form.set({ url: value })}
        help="Square's contract for the whole booking."
        placeholder="https://…"
      />
      {money.contractUrl && (
        <div className="flex flex-wrap items-center justify-between gap-x-5">
          <p className="text-[0.9375rem] text-muted">
            {money.contractAddedAt &&
              `Added ${formatHumanDate(money.contractAddedAt, { timeZone: STUDIO_TIME_ZONE })}`}
          </p>
          <Button variant="text" disabled={!!busy} onClick={remove}>
            Remove<span className="sr-only"> the contract</span>
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          variant="main"
          size="sm"
          disabled={!form.dirty || !url.trim() || !!busy}
          loading={busy === "save"}
          loadingLabel="Saving…"
        >
          Save contract
        </Button>
        {line()}
      </div>
      {contract && (
        <div className="space-y-1">
          {contract.text && <CopyButton text={contract.text} label="Copy contract details" />}
          <p className="text-[0.9375rem] text-muted">{contract.line}</p>
        </div>
      )}
    </form>
  );
}

// The fields a new payment and an open one share.
function PaymentFields({
  id,
  kinds,
  values,
  onKind,
  onChange,
  amountError,
}: {
  id: string;
  kinds: readonly { value: string; label: string }[];
  values: { kind: string; label: string; amount: string; due: string; link: string };
  onKind: (kind: string) => void;
  onChange: (values: { label?: string; amount?: string; due?: string; link?: string }) => void;
  amountError?: string;
}) {
  return (
    <div className="@container">
      <div className="grid items-start gap-4 @md:grid-cols-2">
        <SelectField id={`${id}-kind`} label="Kind" value={values.kind} onChange={onKind} options={kinds} />
        <TextField
          id={`${id}-label`}
          label="Shown as (optional)"
          value={values.label}
          onChange={(label) => onChange({ label })}
          placeholder={`e.g. ${paymentKindLabel(values.kind as BookingPayment["kind"])}`}
          maxLength={PAYMENT_LABEL_MAX}
        />
        <TextField
          id={`${id}-amount`}
          label="Amount (optional)"
          value={values.amount}
          onChange={(amount) => onChange({ amount })}
          error={amountError}
        />
        <DateField id={`${id}-due`} label="Due (optional)" value={values.due} onChange={(due) => onChange({ due })} />
        <div className="@md:col-span-2">
          <TextField
            id={`${id}-link`}
            label="Link (optional)"
            type="url"
            value={values.link}
            onChange={(link) => onChange({ link })}
            placeholder="https://…"
          />
        </div>
      </div>
    </div>
  );
}

const EMPTY = { label: "", amount: "", due: "", link: "" };

function AddPayment({ booking, hasRetainer }: { booking: Named; hasRetainer: boolean }) {
  const { busy, act, line } = useActions();
  const [values, setValues] = useState(EMPTY);
  // The kind picked. A booking takes one retainer, so once it has one a new
  // payment is a payment.
  const [picked, setPicked] = useState("retainer");
  const [tried, setTried] = useState(false);
  const kind = hasRetainer ? "payment" : picked;
  const amount = parseDollars(values.amount);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (amount.error !== undefined) {
      setTried(true);
      focusOn("booking-payment-amount");
      return;
    }
    if (halfTyped(document.getElementById("booking-payment-due"), values.due)) return;
    const body = {
      action: "payment-add",
      bookingId: booking.id,
      kind,
      label: values.label,
      amount: values.amount,
      due: values.due || null,
      link: values.link,
    };
    if (await act("add", body, "Added.")) {
      setValues(EMPTY);
      setTried(false);
    }
  }

  return (
    <form onSubmit={add} noValidate aria-labelledby="booking-payment-heading" className="space-y-4">
      <h5 id="booking-payment-heading" className={headingClass}>
        Add a payment
      </h5>
      <PaymentFields
        id="booking-payment"
        kinds={hasRetainer ? PAYMENT_KINDS.filter((k) => k.value !== "retainer") : PAYMENT_KINDS}
        values={{ ...values, kind }}
        onKind={setPicked}
        onChange={(next) => setValues((all) => ({ ...all, ...next }))}
        amountError={tried ? amount.error : undefined}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="main" size="sm" loading={busy === "add"} loadingLabel="Adding…">
          Add payment
        </Button>
        {line()}
      </div>
    </form>
  );
}

type PaymentChange = Record<"kind" | "label" | "amount" | "due" | "link" | "paid", string>;

// One payment's fields, opened under its row. `save` posts the changes and
// answers whether they were saved.
function EditPayment({
  payment,
  name,
  mayRetain,
  busy,
  line,
  save,
  cancel,
}: {
  payment: BookingPayment;
  // The payment's name as its row's buttons give it.
  name: string;
  // No other payment is the retainer.
  mayRetain: boolean;
  busy: boolean;
  line: React.ReactNode;
  save: (changes: Record<string, unknown>) => Promise<boolean>;
  cancel: () => void;
}) {
  const id = `booking-payment-${payment.id}`;
  const form = useSavedFields<PaymentChange>({
    kind: payment.kind,
    label: payment.label,
    amount: dollars(payment.amountCents),
    due: payment.dueAt ?? "",
    link: payment.url ?? "",
    paid: payment.paidAt ?? "",
  });
  const { fields, changed } = form;
  const [tried, setTried] = useState(false);
  const amount = parseDollars(fields.amount);

  // A payment still called by its kind takes the new kind's name with it.
  function pickKind(kind: string) {
    const kindName = (value: string) => paymentKindLabel(value as BookingPayment["kind"]);
    form.set({ kind, ...(fields.label.trim() === kindName(fields.kind) ? { label: kindName(kind) } : {}) });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.dirty) return;
    if (amount.error !== undefined) {
      setTried(true);
      focusOn(`${id}-amount`);
      return;
    }
    const box = (name: "due" | "paid") => document.getElementById(`${id}-${name}`);
    if (halfTyped(box("due"), fields.due) || halfTyped(box("paid"), fields.paid)) return;
    await save({
      ...(changed.kind !== undefined ? { kind: changed.kind } : {}),
      ...(changed.label !== undefined ? { label: changed.label } : {}),
      ...(changed.amount !== undefined ? { amount: orNull(changed.amount) } : {}),
      ...(changed.due !== undefined ? { due: orNull(changed.due) } : {}),
      ...(changed.link !== undefined ? { link: orNull(changed.link) } : {}),
      ...(changed.paid !== undefined ? { paid: orNull(changed.paid) } : {}),
    });
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label={`Edit ${name}`}
      className="mt-2 mb-1 space-y-4 rounded-lg border border-border p-4"
    >
      <PaymentFields
        id={id}
        kinds={mayRetain ? PAYMENT_KINDS : PAYMENT_KINDS.filter((k) => k.value !== "retainer")}
        values={fields}
        onKind={pickKind}
        onChange={form.set}
        amountError={tried ? amount.error : undefined}
      />
      <DateField
        id={`${id}-paid`}
        label="Paid on (optional)"
        value={fields.paid}
        onChange={(paid) => form.set({ paid })}
      />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <Button type="submit" variant="main" size="sm" disabled={!form.dirty} loading={busy} loadingLabel="Saving…">
          Save payment
        </Button>
        <Button variant="text" onClick={cancel}>
          Cancel
        </Button>
        {line}
      </div>
    </form>
  );
}

function Payments({ booking, money, welcomeNext }: { booking: Named; money: Money; welcomeNext: boolean }) {
  const { busy, last, act, line, clear } = useActions();
  const [editing, setEditing] = useState("");
  const { payments } = money;
  const retainer = retainerOf(money);
  const names = numbered(payments.map((p) => p.label));
  const editId = (id: string) => `booking-payment-${id}-edit`;
  // The open form's own line shows in it, and every other one under the list.
  const inForm = payments.some((p) => p.id === editing) && last?.key === `save ${editing}`;

  function close(id: string) {
    setEditing("");
    focusOn(editId(id));
  }

  function togglePaid(p: BookingPayment) {
    const done =
      p.kind !== "retainer"
        ? p.paidAt
          ? "Marked unpaid."
          : "Marked paid."
        : p.paidAt
          ? "Marked unpaid. No session moved back."
          : welcomeNext
            ? "Marked paid. The booking welcome comes next."
            : "Marked paid.";
    void act(
      p.id,
      { action: "payment-edit", bookingId: booking.id, paymentId: p.id, paid: p.paidAt ? null : isoFromDate() },
      done,
      false,
    );
  }

  function remove(p: BookingPayment) {
    const question = `Remove "${p.label}" from ${booking.label}?${p.paidAt ? " The record that it was paid goes with it." : ""}`;
    if (!window.confirm(question)) return;
    void act(p.id, { action: "payment-remove", bookingId: booking.id, paymentId: p.id }, "Removed.", false);
  }

  async function save(p: BookingPayment, changes: Record<string, unknown>) {
    const saved = await act(
      `save ${p.id}`,
      { action: "payment-edit", bookingId: booking.id, paymentId: p.id, ...changes },
      "Saved.",
    );
    if (saved) close(p.id);
    return saved;
  }

  return (
    <section aria-labelledby="booking-payments-heading" className="space-y-3">
      <h4 id="booking-payments-heading" className={headingClass}>
        Payments
      </h4>
      {payments.length > 0 && (
        <ul className="divide-y divide-border">
          {payments.map((p, i) => (
            <li key={p.id} className="py-3 wrap-anywhere">
              <div className="flex flex-wrap items-baseline justify-between gap-x-5">
                <span className="min-w-0 font-medium">{p.label}</span>
                <span className={p.amountCents === undefined ? "text-muted" : ""}>
                  {dollars(p.amountCents) || "No amount yet"}
                </span>
              </div>
              <div className="text-sm text-muted">
                {invoiceState(p)}
                {" · "}
                {p.url ? (
                  <a href={p.url} target="_blank" rel="noreferrer" className={textLink}>
                    Open the invoice<span className="sr-only"> {names[i]}</span>
                  </a>
                ) : (
                  "No link yet"
                )}
              </div>
              <div className="flex flex-wrap gap-x-5">
                <Button variant="text" disabled={!!busy} onClick={() => togglePaid(p)}>
                  {p.paidAt ? "Mark unpaid" : "Mark paid"}
                  <span className="sr-only"> {names[i]}</span>
                </Button>
                <Button
                  id={editId(p.id)}
                  variant="text"
                  aria-expanded={editing === p.id}
                  onClick={() => {
                    clear();
                    setEditing(editing === p.id ? "" : p.id);
                  }}
                >
                  Edit<span className="sr-only"> {names[i]}</span>
                </Button>
                <Button variant="text" disabled={!!busy} onClick={() => remove(p)}>
                  Remove<span className="sr-only"> {names[i]}</span>
                </Button>
              </div>
              {editing === p.id && (
                <EditPayment
                  payment={p}
                  name={names[i]}
                  mayRetain={!retainer || retainer.id === p.id}
                  busy={busy === `save ${p.id}`}
                  line={inForm ? line() : null}
                  save={(changes) => save(p, changes)}
                  cancel={() => {
                    clear();
                    close(p.id);
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {!inForm && last && <div>{line()}</div>}
      <AddPayment booking={booking} hasRetainer={!!retainer} />
    </section>
  );
}

function Plan({ booking, money, packages }: { booking: Named; money: Money; packages: string[] }) {
  const { busy, act, line } = useActions();
  const form = useSavedFields({
    plan: money.plan ?? "",
    package: money.packageName ?? "",
    total: dollars(money.totalCents),
    credit: dollars(money.creditCents),
    note: money.creditNote ?? "",
  });
  const { fields, changed } = form;
  const [tried, setTried] = useState(false);
  const total = parseDollars(fields.total);
  const credit = parseDollars(fields.credit);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form.dirty) return;
    if (total.error !== undefined || credit.error !== undefined) {
      setTried(true);
      focusOn(total.error !== undefined ? "booking-total" : "booking-credit");
      return;
    }
    const posted = changed;
    const terms = Object.fromEntries(Object.entries(posted).map(([key, value]) => [key, orNull(value)]));
    if (!(await act("save", { action: "terms", bookingId: booking.id, ...terms }, "Saved."))) return;
    setTried(false);
    // The fields as they were saved: an amount written the site's way, and no
    // note without a credit.
    form.settle(posted, {
      ...posted,
      ...(posted.package !== undefined ? { package: posted.package.trim() } : {}),
      ...(posted.total !== undefined ? { total: dollars(total.cents ?? undefined) } : {}),
      ...(posted.credit !== undefined ? { credit: dollars(credit.cents ?? undefined) } : {}),
      ...(posted.note !== undefined ? { note: credit.cents === null ? "" : posted.note.trim() } : {}),
    });
  }

  const lines = totalLines(money);
  return (
    <form onSubmit={save} noValidate aria-labelledby="booking-plan-heading" data-prints="" className="space-y-4">
      <h4 id="booking-plan-heading" className={headingClass}>
        Plan
      </h4>
      <div className="@container">
        <div className="grid items-start gap-4 @md:grid-cols-2">
          <div className="@md:col-span-2">
            <SelectField
              id="booking-plan"
              label="How it's paid"
              value={fields.plan}
              onChange={(plan) => form.set({ plan })}
              placeholder="Not set yet"
              clearable
              options={BOOKING_PLANS}
            />
          </div>
          <div className="@md:col-span-2">
            <TextField
              id="booking-package"
              label="Package (optional)"
              value={fields.package}
              onChange={(value) => form.set({ package: value })}
              maxLength={BOOKING_PACKAGE_MAX}
              help={
                fields.package.trim() === SOLO_HYBRID && !packages.includes(SOLO_HYBRID)
                  ? "Set Solo Hybrid on the film session too, so the hub waits for both the gallery and the film."
                  : undefined
              }
            />
            {packages.length > 0 && (
              <div className="flex flex-wrap gap-x-5">
                {packages.map((name) => (
                  <Button key={name} variant="text" onClick={() => form.set({ package: name })}>
                    Use {name}
                  </Button>
                ))}
              </div>
            )}
          </div>
          <TextField
            id="booking-total"
            label="Total (optional)"
            value={fields.total}
            onChange={(value) => form.set({ total: value })}
            error={tried ? total.error : undefined}
          />
          <TextField
            id="booking-credit"
            label="Credit (optional)"
            value={fields.credit}
            onChange={(value) => form.set({ credit: value })}
            help="Taken off the total. Leave out anything listed as a payment above."
            error={tried ? credit.error : undefined}
          />
        </div>
      </div>
      <Field id="booking-credit-note" label="What the credit is for (optional)" help="Only you see this.">
        <textarea
          id="booking-credit-note"
          rows={2}
          maxLength={CREDIT_NOTE_MAX}
          value={fields.note}
          onChange={(e) => form.set({ note: e.target.value })}
          aria-describedby={helpId("booking-credit-note")}
          className={inputClass}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          variant="main"
          size="sm"
          disabled={!form.dirty}
          loading={busy === "save"}
          loadingLabel="Saving…"
        >
          Save plan
        </Button>
        {line()}
      </div>
      {lines.length > 0 && (
        <div className="space-y-1">
          {lines.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      )}
    </form>
  );
}

// How they'll pay is each session's own column, set here on all of them. It
// starts from the session this page shows.
function Method({ booking, method, methods }: { booking: Named; method: string; methods: string[] }) {
  const { busy, act, line } = useActions();
  const form = useSavedFields({ method });
  const value = form.fields.method;
  const differ = methods.some((m) => m !== methods[0]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (await act("save", { action: "method", bookingId: booking.id, method: orNull(value) }, "Saved for every session.")) {
      form.settle({ method: value });
    }
  }

  return (
    <form onSubmit={save} data-prints="" className="space-y-3">
      <div>
        <h4>
          <label htmlFor="booking-method" className={labelClass}>
            How they&rsquo;ll pay
          </label>
        </h4>
        <SelectField
          id="booking-method"
          value={value}
          onChange={(next) => form.set({ method: next })}
          placeholder="Not chosen yet"
          clearable
          options={PAYMENT_METHODS}
          help={differ ? "The sessions have different ones now. Saving sets them all." : undefined}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          variant="main"
          size="sm"
          disabled={methods.every((m) => m === value)}
          loading={busy === "save"}
          loadingLabel="Saving…"
        >
          Save for every session
        </Button>
        {line()}
      </div>
    </form>
  );
}

function OnTheSessions({ booking, papers, hasRetainer }: { booking: Named; papers: PanelPaper[]; hasRetainer: boolean }) {
  const { busy, last, act, line } = useActions();
  // The last one moved, so the refreshed page has no list; the line stays.
  if (!papers.length) return last ? <div>{line()}</div> : null;

  const names = numbered(papers.map((p) => `${p.label} from ${p.session}`));

  function move(p: PanelPaper, as: "contract" | "retainer" | "payment") {
    const kept = as === "contract" ? "" : as === "retainer" ? " as the retainer" : " as a payment";
    const question =
      `Move "${p.label}" from ${p.session} to ${booking.label}${kept}? ` +
      "It leaves that session's links, and the client sees it at the top of the booking.";
    if (!window.confirm(question)) return;
    void act(
      `${p.projectId} ${p.id}`,
      { action: "move-paper", bookingId: booking.id, projectId: p.projectId, documentId: p.id, as },
      "Moved.",
      false,
    );
  }

  return (
    <section aria-labelledby="booking-papers-heading" className="space-y-3">
      <h4 id="booking-papers-heading" className={headingClass}>
        On the sessions
      </h4>
      <ul className="divide-y divide-border">
        {papers.map((p, i) => {
          const named = <span className="sr-only"> {names[i]}</span>;
          return (
            <li key={`${p.projectId} ${p.id ?? i}`} className="py-3 wrap-anywhere">
              <a href={p.href} target="_blank" rel="noreferrer" className={`font-medium ${textLink}`}>
                {p.label}
              </a>
              <div className="text-sm text-muted">
                {[p.session, p.type === "invoice" ? invoiceState(p) : ""].filter(Boolean).join(" · ")}
              </div>
              {p.stored ? (
                <p className="mt-1 text-[0.9375rem] text-muted">A stored PDF stays on its session.</p>
              ) : (
                p.id && (
                  <div className="flex flex-wrap gap-x-5">
                    {p.type === "contract" ? (
                      <Button variant="text" disabled={!!busy} onClick={() => move(p, "contract")}>
                        Move to the booking{named}
                      </Button>
                    ) : (
                      <>
                        {!hasRetainer && (
                          <Button variant="text" disabled={!!busy} onClick={() => move(p, "retainer")}>
                            Move as the retainer{named}
                          </Button>
                        )}
                        <Button variant="text" disabled={!!busy} onClick={() => move(p, "payment")}>
                          Move as a payment{named}
                        </Button>
                      </>
                    )}
                  </div>
                )
              )}
            </li>
          );
        })}
      </ul>
      {last && <div>{line()}</div>}
    </section>
  );
}

export default function BookingMoney({
  booking,
  money,
  contract,
  welcomeNext,
  packages,
  method,
  methods,
  papers,
}: PanelMoney & { booking: Named }) {
  return (
    <section
      id="booking-money"
      aria-labelledby="booking-money-heading"
      className="lands space-y-6 *:not-first:border-t *:not-first:border-border *:not-first:pt-5"
    >
      <div className="space-y-1">
        <h3 id="booking-money-heading" className="font-serif text-xl leading-snug">
          Contract and payments
        </h3>
        <p className="text-[0.9375rem] text-muted">
          The client sees these at the top of their booking page as soon as you save. Nothing is emailed.
        </p>
      </div>
      <Contract booking={booking} money={money} contract={contract} />
      <Payments booking={booking} money={money} welcomeNext={welcomeNext} />
      <Plan booking={booking} money={money} packages={packages} />
      <Method booking={booking} method={method} methods={methods} />
      <OnTheSessions booking={booking} papers={papers} hasRetainer={!!retainerOf(money)} />
    </section>
  );
}
