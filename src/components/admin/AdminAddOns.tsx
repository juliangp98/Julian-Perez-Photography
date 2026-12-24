"use client";

// The add-ons agreed on beside a project's package (a second photographer, an
// album): lists them with their prices, adds one and removes one. One is
// picked from the service's list in Studio, which fills in its name and price
// to keep or change, or written from scratch. Each change posts to
// /api/admin/update, says how it went and refreshes the page. Why one didn't
// work shows beside the button pressed, with what was typed still there. With
// no answer, a second press on Add could list one twice, so its line says to
// look first (`once`). A Remove button ends with the add-on it acts on, for
// screen readers, and once its row is gone the focus goes to the next one's,
// or to the Name box when none is left.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Button from "@/components/ui/Button";
import FormStatus, { lineCleared } from "@/components/ui/FormStatus";
import SelectField from "@/components/ui/fields/SelectField";
import TextField from "@/components/ui/fields/TextField";
import { ADD_ON_NAME_MAX, ADD_ON_PRICE_MAX, ADD_ON_REFUSAL, addOnText, type ProjectAddOn } from "@/lib/add-ons";
import { postJson } from "@/lib/post-json";
import type { AddOn } from "@/lib/types";

const FAILED = "Couldn't save that. Try again.";
const OTHER = "other";
const NAME_ID = "add-on-name";
const focusName = () => document.getElementById(NAME_ID)?.focus();

export default function AdminAddOns({
  projectId,
  addOns,
  offered,
}: {
  projectId: string;
  addOns: ProjectAddOn[];
  // The service's add-ons at the prices the project began under (pricesFor in
  // price-history.ts), none before the project has a service.
  offered: Pick<AddOn, "name" | "price" | "priceYear">[];
}) {
  const router = useRouter();
  // The one picked from the list, by its line there, OTHER, or "" for none. A
  // list that changed while the page was open may no longer hold it.
  const [picked, setPicked] = useState("");
  const lines = new Map(offered.map((a) => [`${a.name} · ${a.price}`, a]));
  const earlierYear = offered.find((a) => a.priceYear)?.priceYear;
  const chosen = picked === OTHER || lines.has(picked) ? picked : "";
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState<string | null>(null); // "add" | the add-on being removed
  // Why the last change didn't work, and what it was: "add", or the add-on
  // being removed.
  const [error, setError] = useState<{ at: string; text: string } | null>(null);
  const [done, setDone] = useState("");
  // The add-on being removed and where its row stood, until it leaves the list.
  const listRef = useRef<HTMLUListElement>(null);
  const leaving = useRef<{ id: string; index: number } | null>(null);

  useEffect(() => {
    const gone = leaving.current;
    if (!gone || addOns.some((a) => a.id === gone.id)) return;
    leaving.current = null;
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [];
    const next = buttons[gone.index] ?? buttons[gone.index - 1];
    if (next) next.focus();
    else focusName();
  }, [addOns]);

  async function post(body: Record<string, unknown>, busyKey: string, doneText: string) {
    setBusy(busyKey);
    setError(null);
    setDone("");
    const adding = busyKey === "add";
    const sent = await postJson(
      "/api/admin/update",
      { id: projectId, ...body },
      { fallback: FAILED, typed: adding, ...(adding ? { once: "hub" as const } : {}) },
    );
    setBusy(null);
    if (!sent.ok) {
      setError({ at: busyKey, text: sent.error });
      return false;
    }
    setDone(doneText);
    router.refresh();
    return true;
  }

  // A listed one fills both boxes. "Something else" clears what a listed one
  // filled in, and keeps what was typed without one.
  function pick(value: string) {
    const listed = lines.get(value);
    if (listed) {
      setName(listed.name.slice(0, ADD_ON_NAME_MAX));
      setPrice(listed.price.slice(0, ADD_ON_PRICE_MAX));
    } else if (picked !== "" && picked !== OTHER) {
      setName("");
      setPrice("");
    }
    setPicked(value);
  }

  async function remove(id: string, index: number) {
    leaving.current = { id, index };
    if (!(await post({ removeAddOnId: id }, id, "Removed."))) leaving.current = null;
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setDone("");
      setError(null);
      await lineCleared();
      setError({ at: "add", text: ADD_ON_REFUSAL.unnamed });
      focusName();
      return;
    }
    const addAddOn = { name: name.trim(), ...(price.trim() ? { price: price.trim() } : {}) };
    if (await post({ addAddOn }, "add", "Added.")) {
      setPicked("");
      setName("");
      setPrice("");
    }
  }

  return (
    <div>
      {addOns.length > 0 && (
        <ul ref={listRef} className="mb-4 divide-y divide-border border-b border-border">
          {addOns.map((a, i) => (
            <li key={a.id} className="py-2 text-sm">
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words">
                  {a.name}
                  {a.price && <span className="text-muted">{` · ${a.price}`}</span>}
                </span>
                <Button
                  variant="text"
                  className="whitespace-nowrap"
                  disabled={busy !== null}
                  loading={busy === a.id}
                  loadingLabel="Removing…"
                  onClick={() => void remove(a.id, i)}
                >
                  Remove<span className="sr-only"> {addOnText(a)}</span>
                </Button>
              </div>
              {error?.at === a.id && <FormStatus state="error" error={error.text} className="mt-1 block" />}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} noValidate aria-label="Add an add-on" className="space-y-3">
        {offered.length > 0 && (
          <SelectField
            id="add-on-pick"
            label="Add-on"
            value={chosen}
            onChange={pick}
            placeholder="Choose one"
            options={[
              ...[...lines.keys()].map((line) => ({ value: line, label: line })),
              { value: OTHER, label: "Something else" },
            ]}
          />
        )}
        {earlierYear && (
          <p className="text-xs text-muted">{`The list has this project's ${earlierYear} prices, from when it began.`}</p>
        )}
        <TextField id={NAME_ID} label="Name" value={name} onChange={setName} maxLength={ADD_ON_NAME_MAX} />
        <TextField
          id="add-on-price"
          label="Price (optional)"
          value={price}
          onChange={setPrice}
          maxLength={ADD_ON_PRICE_MAX}
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            disabled={busy !== null}
            loading={busy === "add"}
            loadingLabel="Adding…"
          >
            Add
          </Button>
          <FormStatus state={error?.at === "add" ? "error" : done ? "ok" : "idle"} ok={done} error={error?.text} />
        </div>
        <p className="text-xs text-muted">The client sees these with their price. Bill them on an invoice.</p>
      </form>
    </div>
  );
}
