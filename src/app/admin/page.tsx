import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/auth-cookies";
import { adminReturnPath } from "@/lib/auth";
import PortalLoginForm from "@/components/portal/PortalLoginForm";

// Admin login (public). The authenticated admin area lives under /admin/* and
// is gated by the proxy + the ADMIN_EMAIL allowlist. noindex.
export const metadata: Metadata = {
  title: "Admin",
  robots: { index: false, follow: false },
};

export default async function AdminLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; from?: string }>;
}) {
  // `from` is the studio page or file the visitor was sent here from (by the
  // proxy, an expired link or the portal's studio line); the sign-in link
  // returns them to it. adminReturnPath keeps only the pages and keys it allows.
  const { error, from } = await searchParams;
  const next = adminReturnPath(from);
  // Already signed in → straight on to that page, else the board.
  if (await getAdminSession()) redirect(next ?? "/admin/projects");

  const errorMsg =
    error === "invalid-link"
      ? "That sign-in link is invalid or has expired. Request a fresh one below."
      : error === "missing-link"
        ? "That link was incomplete. Request a fresh one below."
        : null;

  return (
    <section className="max-w-md mx-auto px-6 lg:px-10 py-20">
      <div className="text-xs uppercase tracking-[0.2em] text-muted">
        Admin
      </div>
      <h1 className="mt-2 font-serif text-4xl">Owner sign-in</h1>
      <p className="mt-4 text-muted leading-relaxed">
        Enter your owner email and I&rsquo;ll send a secure sign-in link.
      </p>
      {errorMsg && (
        <p role="alert" className="mt-4 text-sm text-danger">
          {errorMsg}
        </p>
      )}
      <div className="mt-8">
        <PortalLoginForm
          endpoint="/api/admin/request-link"
          sentMessage="If that email is authorized, a sign-in link is on its way. It expires in 20 minutes."
          next={next}
        />
      </div>
    </section>
  );
}
