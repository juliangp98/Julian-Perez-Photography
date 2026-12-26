// The tags in a page's head that search engines and shared links read.

// A tag's value, as written in the page (entities and all).
export function tag(html: string, key: string): string | undefined {
  const found = html.match(new RegExp(`<(?:meta|link)[^>]*\\s(?:property|name|rel)="${key}"[^>]*>`))?.[0];
  return found?.match(/\s(?:content|href)="([^"]*)"/)?.[1];
}
