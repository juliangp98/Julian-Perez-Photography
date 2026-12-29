"use client";

import { useId, useState, type ReactNode } from "react";
import { ofSession } from "@/components/portal/PartHeading";
import Button from "@/components/ui/Button";
import Panel from "@/components/ui/Panel";

// A part of a page that's folded to one quiet button until it's asked for, then
// opens in a box right under it: the details a client may change, across from
// "Your day" (`heading`), and grouping projects on the dashboard. What's in it
// stays on the page while it's folded, so what was typed is still there when it's
// opened again. The button reads Close meanwhile, and the title heads the box, at
// `level`. `name` is the session it's for on a booking's page, for screen readers.
export default function OpensUnder({
  title,
  heading,
  name,
  level = 2,
  children,
}: {
  title: string;
  heading?: ReactNode;
  name?: string;
  level?: 2 | 3 | 4;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const Title = `h${level}` as "h2" | "h3" | "h4";
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-6">
        {heading}
        <Button
          variant="text"
          aria-expanded={open}
          aria-controls={id}
          // As tall as a heading beside it, so two parts side by side start level.
          className={heading ? "-my-1.5" : undefined}
          onClick={() => setOpen(!open)}
        >
          {open ? "Close" : title}
          <span className="sr-only">
            {open ? ` ${title}` : ""}
            {ofSession(name)}
          </span>
        </Button>
      </div>
      <section id={id} aria-label={`${title}${ofSession(name)}`} hidden={!open} className="mt-3 mb-4 print:hidden">
        <Panel>
          <Title className="font-serif text-[1.3125rem] leading-snug">{title}</Title>
          {children}
        </Panel>
      </section>
    </>
  );
}
