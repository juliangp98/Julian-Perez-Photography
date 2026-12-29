import { redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getAdminSession } from "@/lib/auth-cookies";
import AreaPage, { areaTitle, partTitle } from "@/components/area/AreaPage";
import AreaPart from "@/components/area/AreaPart";
import Panel from "@/components/ui/Panel";
import Badge from "@/components/ui/Badge";
import CopyField from "@/components/ui/CopyField";
import Fold, { Folds } from "@/components/ui/Fold";
import { textLink } from "@/components/ui/tab-look";
import { getServices, getSiteSettings } from "@/lib/content";
import { TOOLS, notSetLine, sharedLinks, siteServices, type ServiceLink } from "@/lib/admin-links";
import { unfinishedSetup } from "@/lib/config";

// What Julian shares and what he uses: the links he sends clients (each with
// a Copy action), the tools he works in, and the services the site runs on
// with whether each is set up, including any setting production still needs.
export const metadata: Metadata = {
  title: "Links · Admin",
  robots: { index: false, follow: false },
};

// A dashboard or tool as a row: its link, what it's for, and anything the page
// adds (whether it's set up).
function ServiceRow({ link, children }: { link: ServiceLink; children?: ReactNode }) {
  const row = "group/row flex items-center justify-between gap-5";
  const name = (
    <>
      <span className="min-w-0 underline decoration-rule underline-offset-4 transition group-hover/row:decoration-accent">
        {link.label}
      </span>{" "}
      <span aria-hidden className="text-muted">
        {link.internal ? "→" : "↗"}
      </span>
    </>
  );
  return (
    <li className="py-3.5">
      {link.internal ? (
        <Link href={link.href} className={row}>
          {name}
        </Link>
      ) : (
        <a href={link.href} target="_blank" rel="noreferrer" className={row}>
          {name}
        </a>
      )}
      <p className="mt-0.5 text-[0.9375rem] text-muted">{link.desc}</p>
      {children}
    </li>
  );
}

const ROWS = "divide-y divide-border rounded-lg border border-border bg-white px-5";

export default async function AdminLinksPage() {
  if (!(await getAdminSession())) redirect("/admin");
  const [settings, services] = await Promise.all([getSiteSettings(), getServices()]);
  const groups = sharedLinks(settings, services);
  const setup = unfinishedSetup();

  return (
    <AreaPage>
      <h1 className={areaTitle}>Links</h1>
      <p className="mt-2 text-muted">
        What you share with clients, the tools you work in, and the services the site runs on.
      </p>

      <div className="mt-8 grid items-start gap-x-14 gap-y-9 *:min-w-0 lg:grid-cols-2">
        <AreaPart
          id="share-heading"
          title="Links you share"
          note={
            <>
              Copy one into an email or a message. They come from site settings and services in{" "}
              <Link href="/studio" className={textLink}>
                Studio
              </Link>
              .
            </>
          }
        >
          <div className={ROWS}>
            {groups.map((g) => (
              <div key={g.title} className="space-y-1 py-4">
                <h3 className="font-medium">{g.title}</h3>
                <p className="text-[0.9375rem] text-muted">{g.note}</p>
                {g.links.map((l, i) => (
                  <CopyField key={`${i}-${l.label}`} label={l.label} value={l.value} href={l.href} />
                ))}
                {g.missing.length > 0 && <p className="text-[0.9375rem] text-muted">{notSetLine(g.missing)}</p>}
              </div>
            ))}
          </div>
        </AreaPart>

        <AreaPart id="tools-heading" title="Tools you use" note="Where the work happens day to day.">
          <ul className={ROWS}>
            {TOOLS.map((t) => (
              <ServiceRow key={t.label} link={t} />
            ))}
          </ul>
        </AreaPart>
      </div>

      {/* Open when production still needs a setting, so the list is in view. */}
      <div className="mt-9">
        <Folds>
          <Fold
            open={setup.length > 0}
            title={<h2 className={partTitle}>Site services</h2>}
            under="The dashboards behind the site, and whether each is set up."
          >
            <div className="space-y-7">
              {setup.length > 0 && (
                <div id="setup" className="lands">
                  <Panel tone="danger">
                    <h3 className="font-serif text-xl text-danger">Setup isn&rsquo;t finished</h3>
                    <ul className="mt-2 space-y-1.5 wrap-anywhere">
                      {setup.map((s) => (
                        <li key={s.name}>
                          <code>{s.name}</code> <span className="text-muted">{s.without}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-3 text-[0.9375rem] text-muted">
                      Set these in Vercel, then redeploy. docs/configuration.md lists them all.
                    </p>
                  </Panel>
                </div>
              )}
              <div className="grid items-start gap-x-14 gap-y-7 *:min-w-0 lg:grid-cols-2">
                {siteServices().map((g) => (
                  <div key={g.title}>
                    <h3 className="mb-2 font-serif text-xl">{g.title}</h3>
                    <ul className={ROWS}>
                      {g.links.map((l) => (
                        <ServiceRow key={l.label} link={l}>
                          {l.settings?.length ? (
                            <p className="mt-2 text-[0.9375rem] wrap-anywhere">
                              {l.missing.length ? (
                                <>
                                  <Badge tone="warn">Not set</Badge>
                                  <span className="ml-2 text-muted">
                                    Missing:{" "}
                                    {l.missing.map((name, i) => (
                                      <span key={name}>
                                        {i > 0 && ", "}
                                        <code>{name}</code>
                                      </span>
                                    ))}
                                  </span>
                                </>
                              ) : (
                                <Badge tone="good">Configured</Badge>
                              )}
                            </p>
                          ) : null}
                        </ServiceRow>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          </Fold>
        </Folds>
      </div>
    </AreaPage>
  );
}
