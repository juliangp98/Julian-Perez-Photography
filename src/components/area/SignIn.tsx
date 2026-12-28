import type { ReactNode } from "react";
import { getSiteSettings } from "@/lib/content";
import { areaTitle } from "./AreaPage";

// Both sign-in pages, a client's and Julian's: one column under a header with the
// name alone. `error` is what the sign-in link's address says went wrong with it,
// `form` the box for an email, and `children` what else the page offers.

const ERRORS: Record<string, string> = {
  "invalid-link": "That sign-in link is invalid or has expired. Request a fresh one below.",
  "missing-link": "That link was incomplete. Request a fresh one below.",
};

export default async function SignIn({
  title,
  line,
  error,
  form,
  children,
}: {
  title: string;
  line: string;
  error?: string;
  form: ReactNode;
  children?: ReactNode;
}) {
  const { contactEmail } = await getSiteSettings();
  const wrong = error && Object.hasOwn(ERRORS, error) && ERRORS[error];
  return (
    <section className="mx-auto w-full max-w-132 px-6 pt-10 pb-18 sm:pt-20 sm:pb-40">
      <h1 className={areaTitle}>{title}</h1>
      <p className="mt-3 text-[17px] text-muted">{line}</p>
      {wrong && (
        <p role="alert" className="mt-4 text-danger">
          {wrong}
        </p>
      )}
      <div className="mt-7">{form}</div>
      <p className="mt-4.5 text-[15px] text-muted">
        Trouble signing in? Write to{" "}
        <a href={`mailto:${contactEmail}`} className="underline underline-offset-4 wrap-anywhere hover:text-foreground">
          {contactEmail}
        </a>
        .
      </p>
      {children}
    </section>
  );
}
