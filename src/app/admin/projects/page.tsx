import { redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import { getAdminSession } from "@/lib/auth-cookies";
import { serviceTitle } from "@/lib/services-data";
import AreaPage, { areaTitle, partTitle } from "@/components/area/AreaPage";
import ProjectLines from "@/components/admin/ProjectLines";
import ProjectSearch from "@/components/admin/ProjectSearch";
import TodayList from "@/components/admin/TodayList";
import NewProjectForm from "@/components/forms/NewProjectForm";
import { buttonClass } from "@/components/ui/Button";
import { aiEnabled } from "@/lib/ai/ai";
import { boardLine, boardLists, matchesSearch, type BoardList, type BoardRecord } from "@/lib/board";
import { readBoard } from "@/lib/board-store";
import { unfinishedSetup } from "@/lib/config";

// The hub's home: what needs the owner today, then every project, one line each
// under where it stands, the soonest day first where there is one. `?q=` and
// `?service=` narrow the lists and never Today. What's finished is folded away,
// and open when a search finds something in it.
export const metadata: Metadata = {
  title: "Projects · Admin",
  robots: { index: false, follow: false },
};

const ROUTE = "admin/projects";

const projects = (n: number) => `project${n === 1 ? "" : "s"}`;

export default async function AdminProjectsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; service?: string }>;
}) {
  if (!(await getAdminSession())) redirect("/admin");

  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  const serviceFilter = sp.service ?? "";
  const searching = !!(q || serviceFilter);

  const { records, todays, today, catalog, bookingsUnread } = await readBoard(ROUTE);
  const found = records.filter((r) => (!serviceFilter || r.serviceType === serviceFilter) && matchesSearch(r, q));
  const lists = boardLists(found, today);

  // The kinds of session among the projects, for the search's list.
  const services = [...new Set(records.flatMap((r) => r.serviceType || []))]
    .sort()
    .map((s) => ({ value: s, label: serviceTitle(s) ?? s }));

  const linesOf = (list: BoardList<BoardRecord>) => (
    <ProjectLines lines={list.records.map((r) => boardLine(r, todays, today))} />
  );
  const titleOf = (list: BoardList<BoardRecord>) => (
    <h2 className={`mb-3 ${partTitle}`}>
      {list.title} <span className="font-sans text-base text-muted">{list.records.length}</span>
    </h2>
  );

  return (
    <AreaPage>
      {/* Hidden services too: a project can be of one the site doesn't list. */}
      <NewProjectForm
        audience="admin"
        services={catalog.map(({ slug, title }) => ({ slug, title }))}
        title={<h1 className={areaTitle}>Projects</h1>}
      />

      {/* What's missing is listed on the Links page; this points to it. */}
      {unfinishedSetup().length > 0 && (
        <p className="mt-5 text-danger">
          Setup isn&rsquo;t finished.{" "}
          <Link href="/admin/links#setup" className="underline underline-offset-4">
            See what&rsquo;s missing
          </Link>
        </p>
      )}
      {bookingsUnread && (
        <p className="mt-5 text-danger">
          Couldn&rsquo;t load the bookings, so their names are missing here. Reload to try again.
        </p>
      )}

      <div className="mt-6 sm:mt-7">
        <TodayList rows={todays} today={today} />
      </div>

      {records.length === 0 ? (
        <p className="mt-9 max-w-2xl text-muted">
          No client records yet. Inquiries and questionnaire submissions appear here automatically once the Supabase
          store is configured.
        </p>
      ) : (
        <>
          <div className="mt-8 sm:mt-10">
            <ProjectSearch
              initialQuery={q}
              initialService={serviceFilter}
              services={services}
              canAsk={aiEnabled()}
              filtered={searching}
            />
            {searching && (
              <p className="mt-3 text-[0.9375rem] text-muted">
                {found.length} of {records.length} {projects(records.length)}
              </p>
            )}
          </div>

          {found.length === 0 ? (
            <p className="mt-8 text-muted">
              No projects match your search.{" "}
              <Link href="/admin/projects" className="underline underline-offset-4 hover:text-foreground">
                Clear it
              </Link>
            </p>
          ) : (
            <div className="mt-8 space-y-9 sm:mt-9.5 sm:space-y-10">
              {lists.map((list) =>
                list.key === "finished" ? (
                  <details key={list.key} open={searching} className="group">
                    <summary
                      className={`${buttonClass("text")} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
                    >
                      <span className="group-open:hidden">
                        Show {list.records.length} finished {projects(list.records.length)}
                      </span>
                      <span className="hidden group-open:inline">Hide finished projects</span>
                    </summary>
                    <div className="mt-4">
                      {titleOf(list)}
                      {linesOf(list)}
                    </div>
                  </details>
                ) : (
                  <section key={list.key}>
                    {titleOf(list)}
                    {linesOf(list)}
                  </section>
                ),
              )}
            </div>
          )}
        </>
      )}
    </AreaPage>
  );
}
