// A person's first name: the first word of their name, or undefined when
// there's no name. Each caller keeps its own fallback. It imports nothing, so a
// page that greets someone doesn't load the services to do it.
export function firstName(name?: string | null): string | undefined {
  return name?.trim().split(/\s+/)[0] || undefined;
}
