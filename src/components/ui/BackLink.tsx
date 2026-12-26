import Link from "next/link";
import type { ReactNode } from "react";
import { quietLink } from "./tab-look";

// The way back to the page above ("← All projects"). The arrow is drawn here
// and isn't read out. `className` places it. Server-safe.
export default function BackLink({
  href,
  className = "",
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link href={href} className={`${quietLink} ${className}`.trim()}>
      <span aria-hidden>←</span>
      {children}
    </Link>
  );
}
