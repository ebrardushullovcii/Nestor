import { useEffect, useRef } from "react";

const nearest = { block: "nearest" } as const;

/**
 * Each time a round or saved call is opened, brings its row and the company
 * above it into view, once this part of the list is `loaded`. Later scrolling
 * is the person's own.
 */
export function useOpenRowInView(opening: number, loaded: boolean) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = loaded && list.current?.querySelector("[aria-current=page]");
    if (!row) return;
    row.closest("[data-company]")?.firstElementChild?.scrollIntoView(nearest);
    row.scrollIntoView(nearest);
  }, [opening, loaded]);
  return list;
}
