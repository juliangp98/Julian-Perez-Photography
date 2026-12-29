"use client";

// Root-level error boundary for failures in the root layout. It renders its
// own <html> and <body>, and styles inline because the site stylesheet may not
// have loaded. The hex values mirror the theme tokens in globals.css.

import { useReportedError } from "@/components/use-reported-error";
import { CONTACT_EMAIL } from "@/lib/site-settings-data";

export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useReportedError(error, "global");

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily:
            "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif",
          backgroundColor: "#fafaf7",
          color: "#0e0e0e",
        }}
      >
        <main style={{ maxWidth: "32.5rem", padding: "2.5rem 1.5rem", textAlign: "center" }}>
          <h1
            style={{
              fontFamily: "Georgia, 'Times New Roman', serif",
              fontSize: "2.25rem",
              margin: 0,
              lineHeight: 1.2,
            }}
          >
            Something went wrong here.
          </h1>
          <p style={{ color: "#6b6b6b", marginTop: "1rem", lineHeight: 1.6 }}>
            Trying again usually fixes it. If it doesn&rsquo;t, send me a note at{" "}
            <a href={`mailto:${CONTACT_EMAIL}`} style={{ color: "#0e0e0e" }}>
              {CONTACT_EMAIL}
            </a>{" "}
            and I&rsquo;ll sort it out.
          </p>
          <button
            onClick={() => retry()}
            style={{
              marginTop: "2rem",
              minHeight: "44px",
              padding: "0 1.5rem",
              border: "1px solid #8a6e4b",
              borderRadius: "9999px",
              background: "transparent",
              color: "#0e0e0e",
              fontSize: "0.9375rem",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
