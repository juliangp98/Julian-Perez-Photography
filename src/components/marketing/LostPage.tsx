import type { ClosingPlace } from "@/components/marketing/PlaceRows";
import ProblemPage from "@/components/marketing/ProblemPage";
import Button from "@/components/ui/Button";

// What an address with no page shows, and beside it where most people are
// headed. The menu and the footer come from the root layout.
export default function LostPage({ places }: { places: ClosingPlace[] }) {
  return (
    <ProblemPage
      title="This page wandered off."
      line="The link may be old, or the page may have moved. Here’s where most people are headed."
      places={places}
    >
      <Button href="/" variant="main">
        Go to the home page
      </Button>
    </ProblemPage>
  );
}
