"use client";

// A button that uploads one file to a project. It opens the file picker, sends
// the file straight to the private Vercel Blob store under portal/ with a token
// from the upload route (the project kind in src/lib/uploads.ts, which needs a
// signed-in client or the owner), and hands the stored file to `onUploaded`,
// which links it to the project. Once linked, the file opens through the file
// route (fileHref). The caller shows the outcome with its own FormStatus.

import { useRef, useState, type ReactNode } from "react";
import Button, { type ButtonSize, type ButtonVariant } from "./Button";
import { UPLOAD_KINDS, UPLOAD_ROUTE, projectUploadPath, safeName } from "@/lib/uploads";

export default function UploadButton({
  children,
  variant = "secondary",
  size = "md",
  disabled,
  onStart,
  onUploaded,
  onError,
}: {
  children: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  onStart?: () => void;
  // Links the stored file to its project. A throw counts as a failed upload.
  onUploaded: (file: { url: string; name: string }) => Promise<void>;
  onError: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    onStart?.();
    try {
      // Dynamic import keeps the Blob client out of the initial bundle.
      const { upload } = await import("@vercel/blob/client");
      const blob = await upload(projectUploadPath(file.name), file, {
        access: "private",
        handleUploadUrl: UPLOAD_ROUTE,
      });
      // The safe name fits the 200 characters a linked entry's label allows;
      // a picked file's name may run to 255.
      await onUploaded({ url: blob.url, name: safeName(file.name) });
    } catch {
      onError();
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
        onClick={() => inputRef.current?.click()}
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
