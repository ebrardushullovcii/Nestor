import { useState, useEffect, useCallback, useMemo } from "react";
/**
 * Below this window width the sidebar is always the icon rail: one navigation
 * model at every width, never a strip of top tabs.
 */
export const SIDEBAR_RAIL_MAX_WIDTH_PX = 1199;
/**
 * 240px: the longest label in its selected (medium) weight beside the widest
 * scoped count, "Shortlisted" with "9,999 to review", fits on one line, so a
 * destination's name is never cut to "Shortlist…" by its count.
 */
export const SIDEBAR_EXPANDED_WIDTH = "var(--expanded-sidebar-width, 15rem)";
export const SIDEBAR_RAIL_WIDTH = "3.75rem";

function useIsNarrowWindow(maxWidth: number): boolean {
  const query = `(max-width: ${maxWidth}px)`;
  const [narrow, setNarrow] = useState(() => {
    try {
      return window.matchMedia?.(query).matches ?? false;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return undefined;
    const update = () => setNarrow(list.matches);
    update();
    list.addEventListener?.("change", update);
    return () => list.removeEventListener?.("change", update);
  }, [query]);
  return narrow;
}

export function useWorkspaceSidebar(
  storageKey: string,
  maxWidth = SIDEBAR_RAIL_MAX_WIDTH_PX,
) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(storageKey) === "true";
    } catch {
      return false;
    }
  });
  const narrow = useIsNarrowWindow(maxWidth);
  const toggle = useCallback(() => {
    const next = !collapsed;
    try {
      window.localStorage.setItem(storageKey, String(next));
    } catch {
      /* The layout still works without storage. */
    }
    setCollapsed(next);
  }, [collapsed, storageKey]);
  return useMemo(
    () => ({
      collapsed,
      setCollapsed,
      narrow,
      rail: collapsed || narrow,
      toggle,
    }),
    [collapsed, narrow, toggle],
  );
}
