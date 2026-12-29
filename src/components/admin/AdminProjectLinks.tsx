"use client";

// The owner's list of a project's links and files, a row for each: the proposal,
// contract, invoice, highlights, gallery and film links Julian adds, plus
// anything the client uploaded, with what it is, who added it and when, and
// where an invoice stands. Under it is the box that adds one. Adds a link or uploads a file (the shared UploadButton; a
// film takes a link alone), removes one (deleting a file the site stored for
// the project along with it), changes the kind of one a client could have sent
// (a map filed as General), and marks an invoice paid. A stored file opens
// through the file route (fileHref), since the store is private. Every change
// posts to /api/admin/update and refreshes the page, or shows why it didn't
// work beside the button pressed, with what was typed still there; nothing
// here emails the client. With no answer, or a failure partway, adding again
// could list an entry twice, so that line says to look first (`once`). On a
// session of a booking (`booking`), a line under the list leads to where the
// whole booking's contract and payments go.

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { StoredFileOutcome } from "@/lib/blob";
import type { ClientDocumentEntry } from "@/lib/clients";
import type { DeliveryKind } from "@/lib/deliveries";
import {
  CHANGEABLE_KINDS,
  OWNER_DOCUMENT_TYPES,
  documentType,
  documentTypeLabel,
  invoiceState,
  uploaderLabel,
} from "@/lib/labels";
import { fileHref, isProjectFile } from "@/lib/uploads";
import { formatHumanDate, isoFromDate, STUDIO_TIME_ZONE } from "@/lib/field-format";
import { errorMessage, postJson } from "@/lib/post-json";
import AreaPart from "@/components/area/AreaPart";
import ComposeLink from "@/components/admin/ComposeLink";
import FileKind from "@/components/admin/FileKind";
import SelectField from "@/components/ui/fields/SelectField";
import TextField from "@/components/ui/fields/TextField";
import DateField, { halfTyped } from "@/components/ui/fields/DateField";
import Button, { buttonClass } from "@/components/ui/Button";
import Panel from "@/components/ui/Panel";
import UploadButton from "@/components/ui/UploadButton";
import FormStatus, { lineCleared } from "@/components/ui/FormStatus";
import { textLink } from "@/components/ui/tab-look";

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
  // entry id. `file` marks an upload that failed.
  const [error, setError] = useState<{ at: string; text: string; file?: boolean } | null>(null);
  // What the last change did, and whether it was one of the form's: an entry
  // that's changed or gone says so under the list.
  const [done, setDone] = useState<{ text: string; adding: boolean } | null>(null);
  // After a removal whose file couldn't be deleted: where to delete it by hand.
  const [fileError, setFileError] = useState("");
  // The kind chosen takes a link alone, so no upload is offered for it.
  const linkOnly = !!documentType(type)?.linkOnly;
  // The line about an upload that failed waits with its file until a kind that
  // takes one is chosen.
  const addFailed = error?.at === "add" && !(error.file && linkOnly);

  function clearLines() {
    setError(null);
    setDone(null);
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
    setDone({ text: (file && REMOVED_LINE[file]) || doneText, adding });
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
    <div className="space-y-9">
      <div>
        {documents.length === 0 ? (
          <p className="text-muted">
            Nothing here yet. Add the contract, invoice, highlights, gallery or
            film link below and the client finds it in their portal.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-white px-5">
            {documents.map((d, i) => {
              const template =
                d.id && announceIds.includes(d.id)
                  ? documentType(d.type)?.template
                  : undefined;
              return (
                <li key={d.id ?? `${d.url}-${i}`} className="py-3">
                  <div className="flex flex-wrap items-center justify-between gap-x-6">
                    <div className="min-w-0 grow basis-64 wrap-anywhere">
                      <a href={fileHref(projectId, d.url)} target="_blank" rel="noreferrer" className={textLink}>
                        {d.label}
                      </a>
                      <p className="text-sm text-muted">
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
                      </p>
                      {d.type === "invoice" && <p className="text-sm">{invoiceState(d)}</p>}
                    </div>
                    {d.id && (
                      <div className="flex max-w-full min-w-0 flex-wrap items-center gap-x-5 gap-y-1">
                        {CHANGEABLE_KINDS.includes(d.type ?? "other") && (
                          <FileKind
                            label={d.label}
                            kind={d.type ?? "other"}
                            saving={busy === d.id}
                            save={(type) => post({ patchDocument: { id: d.id, type } }, d.id!, "Kind changed.")}
                          />
                        )}
                        {d.type === "invoice" && (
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
                        <Button
                          variant="text"
                          loading={busy === d.id}
                          loadingLabel="Saving…"
                          onClick={() => remove(d)}
                        >
                          Remove
                        </Button>
                      </div>
                    )}
                  </div>
                  {d.id && error?.at === d.id && (
                    <FormStatus state="error" error={error.text} className="mt-1 block" />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <FormStatus state={done && !done.adding ? "ok" : "idle"} ok={done?.text} className="mt-2.5 block" />
        {done && fileError && <FormStatus state="error" error={fileError} className="mt-1.5 block" />}
        {booking && (
          <p className="mt-3 text-[0.9375rem] text-muted print:hidden">
            {`A contract or payments for all of ${booking.label} go on the Details tab. `}
            <Link href={`/admin/projects/${projectId}?tab=details#booking-money`} className={textLink}>
              Open contract and payments
            </Link>
          </p>
        )}
      </div>

      <div className="print:hidden">
        <AreaPart title="Add a link or file">
          <Panel size="roomy" className="space-y-5">
            <div className="grid items-start gap-5 sm:grid-cols-2">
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
              <div className={type === "invoice" ? "" : "sm:col-span-2"}>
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
              </div>
              {type === "invoice" && (
                <DateField id="link-due" label="Due (optional)" value={dueAt} onChange={setDueAt} />
              )}
            </div>
            <p className="text-[0.9375rem] text-muted">{movesLine(owes)}</p>
            <div>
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
                {/* Hidden rather than taken out, since it holds the file of an
                    upload that failed. One under way keeps its button. */}
                <div className={linkOnly && busy !== "upload" ? "hidden" : "contents"}>
                  <UploadButton
                    projectId={projectId}
                    variant="text"
                    disabled={busy !== null}
                    failed={!!error?.file}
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
                      setError({ at: "add", text: words, file: true });
                    }}
                  >
                    Upload a file instead
                  </UploadButton>
                </div>
              </div>
              <FormStatus
                state={addFailed ? "error" : done?.adding ? "ok" : "idle"}
                ok={done?.text}
                error={error?.text}
                className="mt-1.5 block"
              />
            </div>
          </Panel>
        </AreaPart>
      </div>
    </div>
  );
}
