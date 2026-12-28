import AreaProblem from "@/components/area/AreaProblem";

// A page of the hub that isn't there, a deleted project's among them.
export default function HubNotFound() {
  return <AreaProblem title="That page doesn’t exist." back={{ href: "/admin/projects", label: "Projects" }} />;
}
