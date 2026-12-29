import type { ReactNode } from "react";
import { getSiteSettings } from "@/lib/content";
import { areaTitle } from "./AreaPage";

// Both sign-in pages, a client's and Julian's: one column under a header with the
// name alone. `form` is the box for an email, and `children` what else the page
// offers.

export default async function SignIn({
  title,
  line,
  form,
  children,
}: {
  title: string;
  line: string;
  form: ReactNode;
  children?: ReactNode;
}) {
  const { contactEmail } = await getSiteSettings();
  return (
    <section className="mx-auto w-full max-w-132 px-6 enlarged:px-3 pt-10 pb-18 sm:pt-20 sm:pb-40">
      <h1 className={areaTitle}>{title}</h1>
      <p className="mt-3 text-[1.0625rem] text-muted">{line}</p>
      <div className="mt-7">{form}</div>
      <p className="mt-4.5 text-[0.9375rem] text-muted">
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
