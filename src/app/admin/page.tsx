import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getAdminSession } from "@/lib/auth-cookies";
import { adminReturnPath } from "@/lib/auth";
import SignIn from "@/components/area/SignIn";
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
  // `from` is the hub's page or file the visitor was sent here from (by the
  // proxy, an expired link or the portal's line for Julian); the sign-in link
  // returns them to it. adminReturnPath keeps only the pages and keys it allows.
  const { error, from } = await searchParams;
  const next = adminReturnPath(from);
  // Already signed in → straight on to that page, else the board.
  if (await getAdminSession()) redirect(next ?? "/admin/projects");

  return (
    <SignIn
      title="Owner sign-in"
      line="Enter your owner email and I’ll send a secure sign-in link."
      form={
        <PortalLoginForm
          endpoint="/api/admin/request-link"
          sentMessage="If that email is authorized, a sign-in link is on its way. It expires in 20 minutes."
          next={next}
          linkError={error}
        />
      }
    />
  );
}
