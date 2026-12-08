import { redirect } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import { getSession } from "@/lib/auth-cookies";
import { listPortalProjects, type ClientRecordSafe } from "@/lib/clients";
import { portalStageFacts } from "@/lib/portal-view";
import { formatEventDate } from "@/lib/field-format";
import { shownLabel, stageLine, stagesFor, type StageProject } from "@/lib/client-status";
import { services } from "@/lib/content";
import { UMBRELLAS, type Umbrella } from "@/lib/types";
import PortalBundles from "@/components/portal/PortalBundles";
import NewProjectForm from "@/components/forms/NewProjectForm";
import { projectDisplayName } from "@/lib/project-name";
import SubNav, { CLIENT_TABS } from "@/components/ui/SubNav";

// The portal home: a menu of the signed-in person's projects, grouped by
// photographic category (umbrella) in the same card style as the services /
// galleries pages. Their own projects come first, then the ones they're the
// partner on (listPortalProjects); each opens in the role the person has on
// it. Bundled projects are pulled into their own accent group so the linked
// relationship is obvious; a partner sees a bundle with only the projects
// they're on, and can link or unlink only those.
export const metadata: Metadata = {
  title: "Your projects",
  robots: { index: false, follow: false },
};

const SERVICE_UMBRELLA: Record<string, Umbrella> = Object.fromEntries(
  services.map((s) => [s.slug, s.umbrella]),
);
const UMBRELLA_TITLE: Record<string, string> = Object.fromEntries(
  UMBRELLAS.map((u) => [u.id, u.title]),
);

function ProjectCard({
  p,
  bundled,
  stage,
}: {
  p: ClientRecordSafe;
  bundled?: boolean;
  // What its stage tracker reads; the card shows the same steps, small.
  stage?: StageProject;
}) {
  const title = projectDisplayName(p);
  const facts = stage ?? { status: p.status };
  const { stages, closed } = stagesFor(facts);
  return (
    <Link
      href={`/portal/projects/${p.id}`}
      className={`block rounded-lg border bg-white p-5 transition ${
        bundled
          ? "border-accent hover:border-foreground"
          : "border-border hover:border-foreground"
      }`}
    >
      <div className="flex items-baseline justify-between gap-3">
        <div className="font-serif text-xl">{title}</div>
        <span className="text-[10px] uppercase tracking-widest text-accent whitespace-nowrap">
          {shownLabel(facts, p.status)}
        </span>
      </div>
      {p.eventDate && (
        <div className="mt-2 text-sm text-muted">{formatEventDate(p.eventDate)}</div>
      )}
      {!closed && facts.status && (
        <div className="mt-3 flex items-center gap-1" role="img" aria-label={stageLine(facts)}>
          {stages.map((s) => (
            <span
              key={s.key}
              className={`h-1 flex-1 rounded-full ${s.state === "upcoming" ? "bg-border" : "bg-accent"}`}
            />
          ))}
        </div>
      )}
    </Link>
  );
}

export default async function PortalProjectsMenuPage() {
  const session = await getSession();
  if (!session) redirect("/portal");
  const all = await listPortalProjects(session.email);
  const facts = await portalStageFacts(all);
  // Projects the viewer owns, as the client or the partner, drive the
  // bundle/category grouping and the owner actions; projects shared with this
  // viewer (as a second photographer) render in their own read-only group.
  const projects = all.filter((p) => p.viewerRole === "owner");
  const shared = all.filter((p) => p.viewerRole === "collaborator");

  // Split bundled vs. loose. Bundles render first as their own accent groups;
  // the rest group by photographic category.
  const bundles = new Map<string, { label: string; items: ClientRecordSafe[] }>();
  const loose: ClientRecordSafe[] = [];
  for (const p of projects) {
    if (p.bundleId) {
      const b = bundles.get(p.bundleId) ?? {
        label: p.bundleLabel || "Bundle",
        items: [],
      };
      b.items.push(p);
      bundles.set(p.bundleId, b);
    } else {
      loose.push(p);
    }
  }

  // Group loose projects by umbrella, in the canonical umbrella order.
  const byUmbrella = new Map<string, ClientRecordSafe[]>();
  for (const p of loose) {
    const u = (p.serviceType && SERVICE_UMBRELLA[p.serviceType]) || "other";
    const arr = byUmbrella.get(u) ?? [];
    arr.push(p);
    byUmbrella.set(u, arr);
  }
  const orderedUmbrellas = [
    ...UMBRELLAS.map((u) => u.id as string),
    "other",
  ].filter((u) => byUmbrella.has(u));

  return (
    <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
      <SubNav items={CLIENT_TABS} logoutAction="/portal/logout" />
      <div className="mt-8 text-xs uppercase tracking-[0.2em] text-muted">
        Your projects
      </div>
      <h1 className="mt-2 font-serif text-4xl">Welcome back</h1>
      <p className="mt-3 text-muted">
        Pick a project to see its status, dates, documents, and to add details.
      </p>

      <div className="mt-8">
        <NewProjectForm audience="portal" />
      </div>

      {all.length === 0 ? (
        <div className="mt-12 p-8 border border-dashed border-border rounded-lg text-center text-muted">
          Nothing here yet. Once you&rsquo;ve inquired or started a
          questionnaire, your projects will show up here.
        </div>
      ) : (
        <div className="mt-10 space-y-14">
          {/* Bundles */}
          {[...bundles.entries()].map(([bundleId, b]) => (
            <div
              key={bundleId}
              className="rounded-lg border-2 border-accent/40 bg-accent/[0.03] p-5 lg:p-6"
            >
              <div className="flex items-center gap-2">
                <span className="text-accent">↔</span>
                <h2 className="font-serif text-2xl">{b.label}</h2>
                <span className="text-xs uppercase tracking-[0.18em] text-muted">
                  Bundle
                </span>
              </div>
              <div className="mt-5 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                {b.items.map((p) => (
                  <ProjectCard key={p.id} p={p} bundled stage={facts.get(p.id)} />
                ))}
              </div>
            </div>
          ))}

          {/* Loose projects, grouped by photographic category */}
          {orderedUmbrellas.map((u) => (
            <div key={u}>
              <h2 className="font-serif text-2xl">
                {UMBRELLA_TITLE[u] ?? "Other"}
              </h2>
              <div className="mt-5 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                {byUmbrella.get(u)!.map((p) => (
                  <ProjectCard key={p.id} p={p} stage={facts.get(p.id)} />
                ))}
              </div>
            </div>
          ))}

          {/* Projects shared with this viewer as a second photographer —
              read-only, kept distinct from their own work. */}
          {shared.length > 0 && (
            <div>
              <h2 className="font-serif text-2xl">Shared with you</h2>
              <p className="mt-1 text-sm text-muted">
                Projects you&rsquo;ve been added to as a second photographer
                (view-only).
              </p>
              <div className="mt-5 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
                {shared.map((p) => (
                  <ProjectCard key={p.id} p={p} stage={facts.get(p.id)} />
                ))}
              </div>
            </div>
          )}

          {/* Link projects into a bundle */}
          {projects.length >= 2 && (
            <PortalBundles
              projects={projects.map((p) => ({
                id: p.id,
                title: projectDisplayName(p),
                bundleLabel: p.bundleLabel,
              }))}
            />
          )}
        </div>
      )}
    </section>
  );
}
