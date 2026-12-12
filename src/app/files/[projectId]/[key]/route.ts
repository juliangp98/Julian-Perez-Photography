// GET /files/<projectId>/<key>: one of a project's stored files, for whoever may
// see it. The store is private, so every page and email links a file here
// (fileHref in src/lib/uploads.ts), and this route reads it with the store's
// token and streams it back.
//
// Who may open what follows the portal's own read rules: the owner, signed in
// to the admin, opens any of a project's files, those of answers held for
// review included; a portal session opens what getProjectForViewer gives
// that email (the project's client or partner its links and files, a second
// photographer the kinds meant for them plus the questionnaire uploads they
// shoot from), never a held answer's. Anyone else, an unknown key and a file
// storage no longer has all get the same 404. A visitor with no session is sent to sign
// in, and comes back here.
//
// A plain GET handler, like the verify routes: defineRoute is for JSON POSTs.
// It sits outside /api and outside the proxy's matcher, so it checks the
// sessions itself. Nothing about the file (its address or name) is logged.

export const runtime = "nodejs";

import * as Sentry from "@sentry/nextjs";
import { NextResponse, type NextRequest } from "next/server";
import { getAdminSession, getSession } from "@/lib/auth-cookies";
import { blobStoreHost, readStoredFile, withoutAddresses, type StoredFile } from "@/lib/blob";
import {
  getClientFull,
  getProjectForViewer,
  isRecordId,
  type ClientRecordFull,
  type ClientRecordSafe,
} from "@/lib/clients";
import { disposition, projectFiles, servedType } from "@/lib/project-files";
import { rateLimitResponse } from "@/lib/request-guard";
import { FILE_KEY_PATTERN } from "@/lib/uploads";

const RATE_LIMIT = { key: "files", max: 120, windowMs: 10 * 60 * 1000 };

// The file route's key: fileKey's 16 lower-case hex characters.
const FILE_KEY = new RegExp(`^${FILE_KEY_PATTERN}$`);

const NOT_FOUND = "That file isn't available.";
const FAILED = "Couldn't open the file. Try again.";
const NOT_SET_UP = "Files aren't set up here.";

// A refusal: a short plain-text answer that nothing stores or indexes.
function refusal(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

// Who is asking: the owner signed in to the admin (checked first), a portal
// session, or nobody. The session reads don't throw.
type Viewer = { kind: "studio" } | { kind: "portal"; email: string };

async function viewerOf(): Promise<Viewer | null> {
  if (await getAdminSession()) return { kind: "studio" };
  const session = await getSession();
  return session ? { kind: "portal", email: session.email } : null;
}

// What a viewer reads of a project to find its files (projectFiles).
type Viewed = { record: ClientRecordFull | ClientRecordSafe | null; answers: boolean; pending: boolean };

// The project as the viewer may see it, whether its questionnaire answers'
// files are theirs to open, and whether the answers held for review are: the
// owner's and a second photographer's answers are, the couple's own aren't,
// since anyone can submit answers matched to a client's email; held answers
// are the owner's alone. Throws when the store can't be read.
async function projectFor(viewer: Viewer, projectId: string): Promise<Viewed> {
  if (viewer.kind === "studio") return { record: await getClientFull(projectId), answers: true, pending: true };
  const viewed = await getProjectForViewer(projectId, viewer.email);
  return { record: viewed?.record ?? null, answers: viewed?.viewerRole === "collaborator", pending: false };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ projectId: string; key: string }> },
) {
  const limited = rateLimitResponse(req, RATE_LIMIT);
  if (limited) return limited;

  const { projectId, key } = await params;
  if (!isRecordId(projectId) || !FILE_KEY.test(key)) return refusal(404, NOT_FOUND);

  // Without a usable token no file can be read, so nobody is sent to sign in
  // for one.
  const storeHost = blobStoreHost();
  if (!storeHost) return refusal(503, NOT_SET_UP);

  const viewer = await viewerOf();
  if (!viewer) {
    const signIn = new URL("/portal", req.nextUrl.origin);
    signIn.searchParams.set("from", `/files/${projectId}/${key}`);
    return NextResponse.redirect(signIn);
  }

  let project: Viewed;
  try {
    project = await projectFor(viewer, projectId);
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "files", stage: "record" } });
    return refusal(502, FAILED);
  }
  const { record, answers, pending } = project;
  if (!record) return refusal(404, NOT_FOUND);

  const file = projectFiles(record, storeHost, { answers, pending }).find((f) => f.key === key);
  if (!file) return refusal(404, NOT_FOUND);

  let stored: StoredFile | null;
  try {
    stored = await readStoredFile(file.url);
  } catch (err) {
    Sentry.captureException(withoutAddresses(err, [file.url]), {
      tags: { route: "files", stage: "read" },
      level: "error",
    });
    return refusal(502, FAILED);
  }
  if (!stored) return refusal(404, NOT_FOUND);

  const type = servedType(stored.contentType);
  const headers = new Headers({
    "Content-Type": type,
    "Content-Disposition": disposition(type, file.name),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
  });
  if (stored.size !== null) headers.set("Content-Length", String(stored.size));
  // Next answers HEAD by running GET and leaving the body unsent, so the read
  // is let go here rather than left open.
  if (req.method === "HEAD") {
    await stored.stream.cancel().catch(() => undefined);
    return new Response(null, { status: 200, headers });
  }
  return new Response(stored.stream, { status: 200, headers });
}
