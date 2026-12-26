// Journal-specific 404. Rendered when `/journal/[slug]` calls `notFound()`
// because the requested post slug either never existed or was unpublished.
// Nested under the slug segment so the "back to journal" pathway stays
// obvious — visitors landing here almost always want the index rather
// than the root site 404.

import Button from "@/components/ui/Button";
import Label from "@/components/ui/Label";
import { pageTitle } from "@/components/ui/PageHeader";

export default function JournalPostNotFound() {
  return (
    <section className="max-w-3xl mx-auto px-6 lg:px-10 py-24 text-center">
      <Label tone="gold">Journal · not found</Label>
      <h1 className={`mt-4 ${pageTitle}`}>That story isn&apos;t here.</h1>
      <p className="mt-5 text-muted">
        It may have been unpublished or moved. The full journal index is a
        good place to start.
      </p>
      <div className="mt-10 flex flex-wrap justify-center gap-x-6 gap-y-2">
        <Button href="/journal" variant="main">
          All journal posts
        </Button>
        <Button href="/" variant="second">
          Back to home
        </Button>
      </div>
    </section>
  );
}
