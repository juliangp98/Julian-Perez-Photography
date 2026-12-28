import AreaProblem from "@/components/area/AreaProblem";
import PortalClosing from "@/components/portal/PortalClosing";

// A page of the portal that isn't there, or isn't this person's: the two read the
// same, so an address tells nobody whether there's a project behind it.
export default function PortalNotFound() {
  return (
    <>
      <AreaProblem
        title="That page isn’t on your account."
        back={{ href: "/portal/dashboard", label: "Your projects" }}
      />
      <PortalClosing />
    </>
  );
}
