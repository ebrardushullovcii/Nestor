import { useEffect, useRef } from "react";
import type { JobNavigation } from "./job-list";

/**
 * Brings the open round or saved call of this list fully into view when it is
 * opened, once the list is `loaded`. Later scrolling is the person's own.
 */
export function useOpenRowInView(
  { selectedKey, reviewId }: JobNavigation,
  loaded: boolean,
) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (loaded)
      list.current
        ?.querySelector("[aria-current=page]")
        ?.scrollIntoView({ block: "nearest" });
  }, [selectedKey, reviewId, loaded]);
  return list;
}
