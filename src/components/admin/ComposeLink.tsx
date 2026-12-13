"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { openCompose } from "@/components/admin/ComposeBar";

// A link that opens the project page's Compose, on the Messages tab, on a
// template. The assessment, the next step and a project's links all hand a
// client email to Compose this way. `href` is a "?compose=<template id>…
// #compose" address on the project page. A same-page change like this leaves
// the scroll where it is and fires no hashchange, so each click (a repeat on
// the same address included) opens the bar by its event and brings it into
// view; when it comes from another tab, the bar opens from the address as it
// mounts (a click that opens a new tab leaves this page alone). What's typed
// and not sent is kept (compose-draft.ts), so a hand-off to another template
// doesn't lose it: the Messages tab, or going back, shows it again.
export default function ComposeLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      scroll={false}
      onNavigate={() => {
        openCompose();
        document.getElementById("compose")?.scrollIntoView();
      }}
      className={className}
    >
      {children}
    </Link>
  );
}
