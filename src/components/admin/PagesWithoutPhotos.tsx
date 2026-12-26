import Panel from "@/components/ui/Panel";
import type { PageWithoutPhotos } from "@/lib/content";

const nameOf = ({ title, films }: PageWithoutPhotos) => (films ? `${title} (needs a film)` : title);

function Line({ said }: { said: string }) {
  return (
    <>
      <span className="font-medium">{said}</span>{" "}
      <span className="mt-1 block text-sm text-muted">Add some in Studio, or hide the page until you have them.</span>
    </>
  );
}

// The site's galleries with nothing on them yet, on the Content page's Website
// copy tab: one is named in the line itself, more are counted there with their
// names folded below, and with none it draws nothing. It's a reminder, not an
// error, and the names are only names, not links.
export default function PagesWithoutPhotos({ pages }: { pages: PageWithoutPhotos[] }) {
  if (!pages.length) return null;
  return (
    <Panel className="mt-8">
      {pages.length === 1 ? (
        <p>
          <Line said={`1 page has no photos yet: ${nameOf(pages[0])}.`} />
        </p>
      ) : (
        <details>
          <summary className="cursor-pointer">
            <Line said={`${pages.length} pages have no photos yet.`} />
          </summary>
          <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-sm">
            {pages.map((page) => (
              <li key={page.slug}>{nameOf(page)}</li>
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}
