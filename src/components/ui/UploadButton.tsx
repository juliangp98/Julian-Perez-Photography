"use client";

// A button that uploads one file to a project. It opens the file picker, sends
// the file straight to the private Vercel Blob store, into the project's own
// folder, with a token from the upload route (the project kind in
// src/lib/uploads.ts, for the project's client or partner, or the owner), and
// hands the stored file to `onUploaded`, which links it to the project. Once
// linked, the file opens through the file route (fileHref). A file too big or
// of the wrong type is refused before anything is sent. The caller shows the
// outcome with its own FormStatus, a failure in the words `onError` is given.
// The file of an upload that failed is kept, and "Try again" beside the button
// sends it without its being picked again.

import { useEffect, useRef, useState, type ReactNode } from "react";
import * as Sentry from "@sentry/nextjs";
import Button, { type ButtonSize, type ButtonVariant } from "./Button";
import { lineCleared } from "./FormStatus";
import {
  UPLOAD_KINDS,
  UPLOAD_ROUTE,
  UPLOAD_WORDS,
  projectFileRefusal,
  projectUploadPath,
  safeName,
  uploadFailureWords,
} from "@/lib/uploads";

// The Blob client, fetched only once there's a file to send. One that can't be
// loaded says nothing of the file, so Sentry hears of it apart from an upload
// that failed.
async function uploader() {
  try {
    return (await import("@vercel/blob/client")).upload;
  } catch (err) {
    Sentry.captureException(err, { level: "warning", tags: { boundary: "uploader" } });
    throw err;
  }
}

export default function UploadButton({
  projectId,
  children,
  variant,
  size = "md",
  disabled,
  failed,
  ready,
  onStart,
  onUploaded,
  onError,
}: {
  projectId: string;
  children: ReactNode;
  variant: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  // Whether the caller's line about a file that didn't go up is on screen,
  // which "Try again" stands beside.
  failed: boolean;
  // Asked when the button is pressed; false keeps the file picker shut.
  ready?: () => boolean;
  onStart?: () => void;
  // Links the stored file to its project. A throw counts as a failed upload.
  onUploaded: (file: { url: string; name: string }) => Promise<void>;
  // Why the file didn't go up, as the person reads it.
  onError: (words: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const againRef = useRef<HTMLButtonElement>(null);
  const [uploading, setUploading] = useState(false);
  // The last file that failed to go up, and whether it's the one going now.
  const [kept, setKept] = useState<File | null>(null);
  const [sentAgain, setSentAgain] = useState(false);

  async function send(file: File) {
    onStart?.();
    setUploading(true);
    try {
      const upload = await uploader();
      const blob = await upload(projectUploadPath(projectId, file.name), file, {
        access: "private",
        handleUploadUrl: UPLOAD_ROUTE,
      });
      setKept(null);
      // The safe name fits the 200 characters a linked entry's label allows;
      // a picked file's name may run to 255.
      await onUploaded({ url: blob.url, name: safeName(file.name) });
    } catch (err) {
      const words = uploadFailureWords(err);
      // One storage refused by its type would only be refused again.
      setKept(words === UPLOAD_WORDS.failed ? file : null);
      onError(words);
    } finally {
      setUploading(false);
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Cleared once it's read, so the same file can be picked again.
    e.target.value = "";
    if (!file) return;
    const refusal = projectFileRefusal(file);
    if (!refusal) return send(file);
    setKept(null);
    onStart?.();
    await lineCleared();
    onError(refusal);
  }

  // "Try again" goes as it's pressed, so when the upload ends the focus is put
  // on it if it's back, and on the button if not, unless it's gone elsewhere.
  useEffect(() => {
    if (uploading || !sentAgain) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSentAgain(false);
    if (document.activeElement === document.body) (againRef.current ?? buttonRef.current)?.focus({ preventScroll: true });
  }, [uploading, sentAgain]);

  return (
    <>
      <Button
        ref={buttonRef}
        variant={variant}
        size={size}
        onClick={() => {
          if (!ready || ready()) inputRef.current?.click();
        }}
        disabled={disabled}
        loading={uploading}
        loadingLabel="Uploading…"
      >
        {children}
      </Button>
      {failed && kept && !uploading && (
        <Button
          ref={againRef}
          variant="text"
          disabled={disabled}
          onClick={() => {
            if (ready && !ready()) return;
            setSentAgain(true);
            void send(kept);
          }}
        >
          Try again
        </Button>
      )}
      {/* The picker itself; the button above opens it. */}
      <input
        ref={inputRef}
        type="file"
        accept={UPLOAD_KINDS.project.contentTypes.join(",")}
        onChange={onFile}
        className="hidden"
        tabIndex={-1}
        aria-hidden
      />
    </>
  );
}
