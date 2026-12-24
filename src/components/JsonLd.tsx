// Structured data for search engines (schema.org JSON-LD), as a plain tag in
// the page's first answer: next/script queues it for the browser's scripts,
// where a reader that runs none finds nothing. Every "<" is written as its
// code, which JSON reads back the same, so no text from Studio can close the
// tag. This is the only raw HTML on the site (style-system.spec.ts).
export default function JsonLd({ data }: { data: object }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }}
    />
  );
}
