// Site-wide 404. Rendered whenever a route segment calls `notFound()` and
// no nearer `not-found.tsx` file exists. The site chrome (Nav + Footer)
// is inherited from the root layout — this component returns the page
// body only.
//
// Copy is intentionally warm rather than apologetic: a mistyped URL is
// the most common cause, and "lost" reads better than "error" for
// visitors who may just be browsing.

import Button from "@/components/ui/Button";
import Label from "@/components/ui/Label";
import { pageTitle } from "@/components/ui/PageHeader";

export default function NotFound() {
  return (
    <section className="max-w-3xl mx-auto px-6 lg:px-10 py-24 text-center">
      <Label tone="gold">404 · Not found</Label>
      <h1 className={`mt-4 ${pageTitle}`}>This page wandered off.</h1>
      <p className="mt-5 text-muted">
        The link may be outdated, or the page might have moved as the site
        evolved. The links below cover where most visitors are headed.
      </p>
      <nav className="mt-10 flex flex-wrap justify-center gap-x-6 gap-y-2">
        <Button href="/" variant="second">
          Home
        </Button>
        <Button href="/portfolio" variant="second">
          Portfolio
        </Button>
        <Button href="/services" variant="second">
          Services
        </Button>
        <Button href="/journal" variant="second">
          Journal
        </Button>
        <Button href="/inquire" variant="main">
          Inquire
        </Button>
      </nav>
    </section>
  );
}
