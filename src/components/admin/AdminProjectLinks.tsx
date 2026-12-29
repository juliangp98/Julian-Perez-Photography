"use client";

// The owner's list of a project's links and files: the proposal, contract,
// invoice, highlights, gallery and film links Julian adds, plus anything the
// client uploaded. Adds a link or uploads a file (the shared UploadButton; a
// film takes a link alone), removes one (deleting a file the site stored for
// the project along with it), changes the kind of one a client could have sent
// (a map filed as General), and marks an invoice paid. A stored file opens
// through the file route (fileHref), since the store is private. Every change
// posts to /api/admin/update and refreshes the page, or shows why it didn't
// work beside the button pressed, with what was typed still there; nothing
// here emails the client. With no answer, or a failure partway, adding again
// could list an entry twice, so that line says to look first (`once`). On a
// session of a booking (`booking`), a line above the form leads to where the
// whole booking's contract and payments go.

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { StoredFileOutcome } from "@/lib/blob";
import type { ClientDocumentEntry } from "@/lib/clients";
import type { DeliveryKind } from "@/lib/deliveries";
import {
  CHANGEABLE_KINDS,
  CLIENT_DOCUMENT_TYPES,
  OWNER_DOCUMENT_TYPES,
  documentType,
  documentTypeLabel,
  invoiceState,
  uploaderLabel,
} from "@/lib/labels";
import { fileHref, isProjectFile } from "@/lib/uploads";
import { formatHumanDate, isoFromDate, STUDIO_TIME_ZONE } from "@/lib/field-format";
import { errorMessage, postJson } from "@/lib/post-json";
import ComposeLink from "@/components/admin/ComposeLink";
import Select from "@/components/ui/fields/Select";
import SelectField from "@/components/ui/fields/SelectField";
import TextField from "@/components/ui/fields/TextField";
import DateField, { halfTyped } from "@/components/ui/fields/DateField";
import Button, { buttonClass } from "@/components/ui/Button";
import UploadButton from "@/components/ui/UploadButton";
import FormStatus, { lineCleared } from "@/components/ui/FormStatus";

// The line after a removal that asked for the entry's file to go too, by what
// happened to the file. A failed delete keeps "Removed." here, and a second
// line says what's left to do.
const REMOVED_LINE: Record<StoredFileOutcome, string> = {
  deleted: "Removed, and the file deleted.",
  gone: "Removed. The file was already gone from storage.",
  shared: "Removed. The file stays, since another project lists it.",
  kept: "Removed. The file wasn't deleted, since storage knows it by another address.",
  failed: "Removed.",
};

const FAILED = "Couldn't save that. Try again.";

// Where adding a first look, a gallery or a full film moves the project, by
// what it owes (stageAfter in src/lib/deliveries.ts).
function movesLine(owes: readonly DeliveryKind[]): string {
  const moves =
    owes.length > 1
      ? "it moves to Delivered once the gallery and the full film are both here"
      : `the ${owes[0] === "film" ? "full film" : "gallery"} to Delivered`;
  return `Adding highlights or a highlight film moves the project to Editing, and ${moves}. Nothing is emailed: use Compose to tell the client.`;
}

// A stored file's path, as Vercel Blob's dashboard lists it.
function storedPath(url: string): string {
  const path = new URL(url).pathname.slice(1);
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export default function AdminProjectLinks({
  projectId,
  documents,
  announceIds,
  owes,
  storeHost,
  booking,
}: {
  projectId: string;
  documents: ClientDocumentEntry[];
  // The entries a Compose template would carry: the current link of each kind
  // that has one. Only those offer "Tell the client".
  announceIds: string[];
  // What the project hands over at the end (owes in src/lib/deliveries.ts).
  owes: readonly DeliveryKind[];
  // The site's own Blob store (blobStoreHost in src/lib/blob.ts), so the
  // remove prompt knows a stored file the way the route does.
  storeHost: string | null;
  // The booking it's a session of.
  booking?: { label: string };
}) {
  const router = useRouter();
  const [type, setType] = useState(OWNER_DOCUMENT_TYPES[0].value);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [busy, setBusy] = useState<string | null>(null); // "add" | "upload" | an entry id
  // Why the last change didn't work, and where: "add" for the form, or an
  // entry id.
  const [error, setError] = useState<{ at: string; text: string } | null>(null);
  const [done, setDone] = useState("");
  // After a removal whose file couldn't be deleted: where to delete it by hand.
  const [fileError, setFileError] = useState("");
  // The kind chosen takes a link alone, so no upload is offered for it.
  const linkOnly = !!documentType(type)?.linkOnly;

  function clearLines() {
    setError(null);
    setDone("");
    setFileError("");
  }

  // Posts one change. A removal that asked for its file to go too answers
  // `file`, which picks the line; `fileUrl` is that entry's address, for the
  // line naming the file when it couldn't be deleted.
  async function post(
    body: Record<string, unknown>,
    busyKey: string,
    doneText: string,
    fileUrl?: string,
  ) {
    setBusy(busyKey);
    clearLines();
    const adding = busyKey === "add" || busyKey === "upload";
    const opts = { typed: adding && !!(label || url || dueAt), ...(adding ? { once: "hub" as const } : {}) };
    const sent = await postJson("/api/admin/update", { id: projectId, ...body }, { fallback: FAILED, ...opts });
    setBusy(null);
    if (!sent.ok) {
      // The route lists an entry before it moves the project on, so one that
      // failed on the way may have listed it.
      const text = adding && sent.status === 500 ? await errorMessage(null, FAILED, opts) : sent.error;
      setError({ at: adding ? "add" : busyKey, text });
      return false;
    }
    const file = sent.json.file as StoredFileOutcome | undefined;
    setDone((file && REMOVED_LINE[file]) || doneText);
    if (file === "failed" && fileUrl) {
      setFileError(
        `The file couldn't be deleted, so it's still in storage. Delete ${storedPath(fileUrl)} in Vercel Blob.`,
      );
    }
    router.refresh();
    return true;
  }

  // The entry to add, with the name falling back to the kind ("Proposal").
  function entry(href: string, fallbackLabel: string) {
    return {
      addDocument: {
        type,
        label: label.trim() || fallbackLabel,
        url: href,
        ...(type === "invoice" && dueAt ? { dueAt } : {}),
      },
    };
  }

  function reset() {
    setLabel("");
    setUrl("");
    setDueAt("");
  }

  // An invoice's due date half typed: its box takes the focus and says so.
  const dueHalfTyped = () => halfTyped(document.getElementById("link-due"), dueAt);

  async function addLink() {
    const href = url.trim();
    if (!/^https?:\/\/\S+$/i.test(href)) {
      clearLines();
      await lineCleared();
      setError({ at: "add", text: "Enter the full link, starting with https://" });
      return;
    }
    if (dueHalfTyped()) return;
    if (await post(entry(href, documentTypeLabel(type)), "add", "Added.")) reset();
  }

  // Removing an entry takes it off the project. A file the site stored for
  // the project is deleted with it, by the same test the route uses, so the
  // question says so and the removal asks for it; any other link only goes
  // from the list.
  function remove(d: ClientDocumentEntry) {
    if (!d.id) return;
    const storedFile = isProjectFile(d.url, storeHost);
    const question = storedFile
      ? `Remove "${d.label}" and delete the file? This can't be undone.`
      : `Remove "${d.label}" from this project?`;
    if (!window.confirm(question)) return;
    if (storedFile) void post({ removeDocumentId: d.id, deleteFile: true }, d.id, "Removed.", d.url);
    else void post({ removeDocumentId: d.id }, d.id, "Removed.");
  }

  function togglePaid(d: ClientDocumentEntry) {
    if (!d.id) return;
    void post(
      { patchDocument: { id: d.id, paidAt: d.paidAt ? null : isoFromDate() } },
      d.id,
      d.paidAt ? "Marked unpaid." : "Marked paid.",
    );
  }

  return (
    <div>
      {documents.length === 0 ? (
        <p className="text-sm text-muted">
          Nothing here yet. Add the contract, invoice, highlights, gallery or
          film link below and the client finds it in their portal.
        </p>
      ) : (
        <ul className="space-y-2">
          {documents.map((d, i) => {
            const template =
              d.id && announceIds.includes(d.id)
                ? documentType(d.type)?.template
                : undefined;
            return (
              <li key={d.id ?? `${d.url}-${i}`} className="rounded-lg border border-border p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <a
                      href={fileHref(projectId, d.url)}
                      target="_blank"
                      rel="noreferrer"
                      className="block truncate text-sm underline underline-offset-4 hover:text-accent"
                    >
                      {d.label}
                    </a>
                    <div className="text-xs text-muted">
                      {[
                        documentTypeLabel(d.type),
                        uploaderLabel(d.uploadedBy),
                        formatHumanDate(d.uploadedAt, {
                          month: "short",
                          timeZone: STUDIO_TIME_ZONE,
                        }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                    {d.type === "invoice" && (
                      <div className="text-xs text-muted">{invoiceState(d)}</div>
                    )}
                  </div>
                  {d.id && (
                    <Button
                      variant="text"
                      className="-my-2.5"
                      loading={busy === d.id}
                      loadingLabel="Saving…"
                      onClick={() => remove(d)}
                    >
                      Remove
                    </Button>
                  )}
                </div>
                {d.id && CHANGEABLE_KINDS.includes(d.type ?? "other") && (
                  <Select
                    density="compact"
                    className="mt-1 print:hidden"
                    aria-label={`What ${d.label} is`}
                    value={d.type ?? "other"}
                    disabled={busy === d.id}
                    onChange={(e) => void post({ patchDocument: { id: d.id, type: e.target.value } }, d.id!, "Kind changed.")}
                  >
                    {CLIENT_DOCUMENT_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </Select>
                )}
                {(template || (d.type === "invoice" && d.id)) && (
                  <div className="flex flex-wrap gap-x-5 gap-y-1">
                    {d.type === "invoice" && d.id && (
                      <Button
                        variant="text"
                        disabled={busy === d.id}
                        onClick={() => togglePaid(d)}
                      >
                        {d.paidAt ? "Mark unpaid" : "Mark paid"}
                      </Button>
                    )}
                    {template && (
                      // The entry's id rides along, so this is its own
                      // hand-off, apart from one on the same template.
                      <ComposeLink
                        href={`?compose=${template}&doc=${d.id}#compose`}
                        className={buttonClass("text")}
                      >
                        Tell the client
                      </ComposeLink>
                    )}
                  </div>
                )}
                {d.id && error?.at === d.id && (
                  <FormStatus state="error" error={error.text} className="mt-2 block" />
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="mt-4 space-y-3 border-t border-border pt-4 print:hidden">
        {booking && (
          <p className="text-sm text-muted">
            {`A contract or payments for all of ${booking.label} go on the Details tab. `}
            <Link
              href={`/admin/projects/${projectId}?tab=details#booking-money`}
              className="underline underline-offset-4 hover:text-accent"
            >
              Open contract and payments
            </Link>
          </p>
        )}
        <h3 className="text-base font-medium">Add a link or file</h3>
        <SelectField
          id="link-type"
          label="Kind"
          value={type}
          onChange={setType}
          options={OWNER_DOCUMENT_TYPES.map((t) => ({ value: t.value, label: t.label }))}
        />
        <TextField
          id="link-label"
          label="Shown as (optional)"
          value={label}
          onChange={setLabel}
          placeholder={`e.g. ${documentTypeLabel(type)}`}
        />
        <TextField
          id="link-url"
          label="Link"
          type="url"
          value={url}
          onChange={setUrl}
          placeholder="https://…"
          help={
            linkOnly
              ? "Paste the video's YouTube address. Your client sees it in their portal as soon as it's added. The WeTransfer copy goes in the email, since its link stops working after a while."
              : undefined
          }
        />
        {type === "invoice" && (
          <DateField id="link-due" label="Due (optional)" value={dueAt} onChange={setDueAt} />
        )}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          <Button
            variant="main"
            size="sm"
            onClick={addLink}
            disabled={!url.trim() || busy === "upload"}
            loading={busy === "add"}
            loadingLabel="Adding…"
          >
            Add link
          </Button>
          {/* An upload already under way keeps its button until it's done. */}
          {(!linkOnly || busy === "upload") && (
            <UploadButton
              projectId={projectId}
              variant="text"
              disabled={busy !== null}
              ready={() => !dueHalfTyped()}
              onStart={() => {
                setBusy("upload");
                clearLines();
              }}
              onUploaded={async (file) => {
                if (await post(entry(file.url, file.name), "upload", "Uploaded.")) reset();
              }}
              onError={(words) => {
                setBusy(null);
                setError({ at: "add", text: words });
              }}
            >
              Upload a file instead
            </UploadButton>
          )}
        </div>
        <FormStatus
          state={error?.at === "add" ? "error" : done ? "ok" : "idle"}
          ok={done}
          error={error?.text}
          className="block"
        />
        {done && fileError && <FormStatus state="error" error={fileError} className="block" />}
        <p className="text-xs text-muted">{movesLine(owes)}</p>
      </div>
    </div>
  );
}
