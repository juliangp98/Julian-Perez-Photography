import type { ReactNode } from "react";
import Button, { buttonClass } from "@/components/ui/Button";
import AreaPage, { areaTitle } from "./AreaPage";

// What stands in for a page of the portal's or the hub's that's missing or that
// broke: what happened, and the way back to the area's first page. `children` is
// what can be done about one that broke, before it. No server code, since the page that broke is
// drawn in the browser.
export default function AreaProblem({
  title,
  line,
  back,
  children,
}: {
  title: string;
  line?: string;
  back: { href: string; label: string };
  children?: ReactNode;
}) {
  return (
    <AreaPage>
      <h1 className={areaTitle}>{title}</h1>
      {line && <p className="mt-3 text-[1.0625rem] text-muted">{line}</p>}
      <div className="mt-6.5 flex flex-wrap gap-x-6 gap-y-2">
        {children ? (
          <>
            {children}
            {/* A full load. An error stays up until the address changes, and the
                page that broke may be the one this leads to. */}
            <a href={back.href} className={buttonClass("second")}>
              {back.label}
            </a>
          </>
        ) : (
          <Button href={back.href} variant="main">
            {back.label}
          </Button>
        )}
      </div>
    </AreaPage>
  );
}
