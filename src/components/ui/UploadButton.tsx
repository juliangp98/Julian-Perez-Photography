"use client";

// A button that uploads one file to a project. It opens the file picker, sends
// the file straight to the private Vercel Blob store, into the project's own
// folder, with a token from the upload route (the project kind in
// src/lib/uploads.ts, for the project's client or partner, or the owner), and
// hands the stored file to `onUploaded`, which links it to the project. Once
// linked, the file opens through the file route (fileHref). A file too big or
// of the wrong type is refused before anything is sent. The caller shows the
// outcome with its own FormStatus, a failure in the words `onError` is given.

import { useRef, useState, type ReactNode } from "react";
import Button, { type ButtonSize, type ButtonVariant } from "./Button";
import {
  UPLOAD_KINDS,
  UPLOAD_ROUTE,
  projectFileRefusal,
  projectUploadPath,
  safeName,
  uploadFailureWords,
} from "@/lib/uploads";

export default function UploadButton({
  projectId,
  children,
  variant = "secondary",
  size = "md",
  disabled,
  ready,
  onStart,
  onUploaded,
  onError,
}: {
  projectId: string;
  children: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  // Asked when the button is pressed; false keeps the file picker shut.
  ready?: () => boolean;
  onStart?: () => void;
  // Links the stored file to its project. A throw counts as a failed upload.
  onUploaded: (file: { url: string; name: string }) => Promise<void>;
  // Why the file didn't go up, as the person reads it.
  onError: (words: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    onStart?.();
    const refusal = projectFileRefusal(file);
    if (refusal) {
      // The cleared line is drawn first, so a screen reader reads the same
      // words out again.
      await new Promise((drawn) => setTimeout(drawn));
      onError(refusal);
      if (inputRef.current) inputRef.current.value = "";
      return;
    }
    setUploading(true);
    try {
      // Dynamic import keeps the Blob client out of the initial bundle.
      const { upload } = await import("@vercel/blob/client");
      const blob = await upload(projectUploadPath(projectId, file.name), file, {
        access: "private",
        handleUploadUrl: UPLOAD_ROUTE,
      });
      // The safe name fits the 200 characters a linked entry's label allows;
      // a picked file's name may run to 255.
      await onUploaded({ url: blob.url, name: safeName(file.name) });
    } catch (err) {
      onError(uploadFailureWords(err));
    } finally {
      setUploading(false);
      // Cleared either way, so the same file can be picked again.
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <>
      <Button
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
