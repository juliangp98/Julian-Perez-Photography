import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import SignIn from "@/components/area/SignIn";
import PortalLoginForm from "@/components/portal/PortalLoginForm";
import { getSession } from "@/lib/auth-cookies";
import { portalReturnPath } from "@/lib/auth";

// Portal login (public). Authenticated portal pages live under /portal/* and
// are gated by the proxy. noindex — this is a private surface.
export const metadata: Metadata = {
  title: "Client portal",
  description: "Sign in to your Julian Perez Photography client portal.",
  robots: { index: false, follow: false },
};

export default async function PortalLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; from?: string }>;
}) {
  // `from` is the portal page or file the visitor was sent here from; the
  // sign-in link returns them to it.
  const { error, from } = await searchParams;
  const next = portalReturnPath(from);
  // A signed-in visitor goes on to that page or file (an expired link's, say),
  // else to their dashboard. The page itself checks access.
  const session = await getSession();
  if (session) redirect(next ?? "/portal/dashboard");
  // Julian opens a project's file by the same link, so the hub's sign-in is
  // offered under the form, and it returns to the same file.
  const hubSignIn = next?.startsWith("/files/")
    ? `/admin?from=${encodeURIComponent(next)}`
    : null;

  return (
    <SignIn
      title="Sign in"
      line="Enter the email you used with me and I’ll send you a secure sign-in link. No password needed."
      error={error}
      form={<PortalLoginForm next={next} />}
    >
      <div className="mt-7 space-y-3 border-t border-border pt-5">
        {hubSignIn && (
          <p>
            Opening this as Julian?{" "}
            <Link href={hubSignIn} className="underline underline-offset-4 hover:text-accent-text">
              Sign in to the hub
            </Link>
            .
          </p>
        )}
        <p>
          No project yet?{" "}
          <Link href="/inquire" className="underline underline-offset-4 hover:text-accent-text">
            Start an inquiry
          </Link>
          .
        </p>
      </div>
    </SignIn>
  );
}
