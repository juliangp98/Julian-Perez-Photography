"use client";

import { useState } from "react";
import { parseFiles, type Field } from "@/lib/questionnaires";
import { UPLOAD_KINDS, UPLOAD_ROUTE, questionnaireUploadPath, safeName } from "@/lib/uploads";
import Button from "@/components/ui/Button";
import FieldChrome, { describedBy } from "@/components/ui/fields/Field";
import type { Value } from "./types";

// File field: uploads to the private Vercel Blob store on selection so the form
// submit payload stays JSON. Each file goes under questionnaires/<slug>/ with a
// token from the upload route (the questionnaire kind in src/lib/uploads.ts,
// whose types and size cap the picker and the size check follow). State holds
// a JSON-encoded `{ url, name, size }[]`, each name made safe (safeName), so it
// always fits the submit check. The list shows names only, a file sent before
// among them: the visitor may not be signed in, and a new file is on no
// project yet, so none has a link to open.

const KIND = UPLOAD_KINDS.questionnaire;
const KIND_MAX_MB = KIND.maxBytes / (1024 * 1024);

export default function FileField({
  field,
  value,
  onChange,
  slug,
  help,
}: {
  field: Field;
  value: Value | undefined;
  onChange: (v: Value) => void;
  slug: string;
  // The lines under the field, the question's own help among them.
  help: React.ReactNode;
}) {
  const files = parseFiles(value);
  const maxFiles = field.maxFiles ?? 10;
  // A field may ask for less than the kind allows, never more.
  const maxSizeMb = Math.min(field.maxFileSizeMb ?? KIND_MAX_MB, KIND_MAX_MB);
  const maxSizeBytes = maxSizeMb * 1024 * 1024;

  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function handleFiles(selected: File[]) {
    if (selected.length === 0) return;
    setMessage(null);
    setUploading(true);
    // The whole body runs inside try/catch/finally: the dynamic import
    // below can throw on a chunk-load failure, and per-file uploads can
    // throw on network errors. Either class of error should leave the
    // UI in a consistent state (button re-enabled, message shown) rather
    // than an unhandled rejection.
    try {
      // Dynamic import keeps @vercel/blob/client out of the initial
      // client bundle for pages that don't use file fields.
      const { upload } = await import("@vercel/blob/client");
      const next = [...files];
      const skipped: string[] = [];
      let added = 0;
      for (const file of selected) {
        if (next.length >= maxFiles) {
          skipped.push(`${file.name} (limit ${maxFiles})`);
          continue;
        }
        if (file.size > maxSizeBytes) {
          skipped.push(`${file.name} (over ${maxSizeMb} MB)`);
          continue;
        }
        try {
          // Event-handler code, not render — the timestamp uniquifies the
          // blob filename so same-named uploads can't collide.
          // eslint-disable-next-line react-hooks/purity
          const blobName = questionnaireUploadPath(slug, file.name, Date.now());
          const blob = await upload(blobName, file, {
            access: "private",
            handleUploadUrl: UPLOAD_ROUTE,
          });
          next.push({ url: blob.url, name: safeName(file.name), size: file.size });
          added += 1;
        } catch {
          skipped.push(`${file.name} (upload failed)`);
        }
      }
      onChange(JSON.stringify(next));
      // Summarize for screen-reader announcement. A spoken "Uploaded 2
      // files" is much more useful than silent state changes.
      const parts: string[] = [];
      if (added > 0) parts.push(`Uploaded ${added} file${added === 1 ? "" : "s"}.`);
      if (skipped.length > 0) parts.push(`Skipped: ${skipped.join(", ")}`);
      setMessage(parts.length > 0 ? parts.join(" ") : null);
    } catch (err) {
      console.error("[questionnaire] file upload failed:", err);
      setMessage(
        "The uploader couldn't load. Please refresh and try again, or attach files to the confirmation email once it arrives.",
      );
    } finally {
      setUploading(false);
    }
  }

  function removeAt(i: number) {
    const next = files.filter((_, j) => j !== i);
    onChange(JSON.stringify(next));
  }

  return (
    <FieldChrome id={field.id} label={field.label} required={field.required} sayRequired help={help}>
      <input
        id={field.id}
        type="file"
        multiple
        disabled={uploading}
        accept={field.accept || KIND.contentTypes.join(",")}
        onChange={(e) => {
          // The files are copied out first: clearing the input empties the
          // list it holds, and the upload reads it only after an await.
          const picked = Array.from(e.target.files ?? []);
          e.target.value = ""; // reset so selecting the same file twice re-fires
          void handleFiles(picked);
        }}
        aria-describedby={describedBy(field.id, { help })}
        className="block w-full text-sm text-muted file:mr-3 file:px-4 file:py-2 file:border-0 file:rounded-full file:bg-foreground file:text-background hover:file:opacity-90 file:cursor-pointer disabled:file:opacity-60"
      />
      {/* Single live region for the uploader so screen readers announce
          in-progress uploads and summary results without the user
          having to hunt for status text. */}
      <div
        role="status"
        aria-live="polite"
        className="mt-2 text-xs text-muted min-h-[1rem]"
      >
        {uploading ? "Uploading…" : message || null}
      </div>
      {files.length > 0 && (
        <ul className="mt-3 space-y-1.5 text-sm">
          {files.map((f, i) => (
            <li key={f.url} className="flex justify-between items-center gap-3">
              <span className="truncate text-foreground">{f.name}</span>
              <Button variant="text" onClick={() => removeAt(i)}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1.5 text-xs text-muted">
        Up to {maxFiles} files, {maxSizeMb} MB each. Images and PDFs.
      </p>
    </FieldChrome>
  );
}

