import { useCallback, useRef, useState, type ComponentType } from "react";

export type Load<P> = () => Promise<{ default: ComponentType<P> }>;

// A piece most visits never use (a viewer, the calendar), fetched the first
// time it's wanted instead of with the page. `load` is its import, kept outside
// the component, and `Part` is null until it's there.
//
// Loaded by hand and not with next/dynamic, which remembers a failure for good.
export function useOnDemand<P extends object>(load: Load<P>) {
  const [Part, setPart] = useState<ComponentType<P> | null>(null);
  const loading = useRef<Promise<void> | null>(null);

  // For a press, whose caller says so when it fails. The next one asks again.
  const bring = useCallback(() => {
    loading.current ??= load().then(
      (loaded) => setPart(() => loaded.default),
      (err) => {
        loading.current = null;
        throw err;
      },
    );
    return loading.current;
  }, [load]);

  // Ahead of any press. Nobody is waiting, so a failure says nothing.
  const ask = useCallback(() => {
    bring().catch(() => {});
  }, [bring]);

  return { Part, bring, ask };
}
