import { useEffect, useRef } from "react";
import { useEffectWhileKeptRouteShown } from "../job-finder/lib/kept-route-visibility";
import { JOB_FINDER_ROUTE_PATHS } from "../job-finder/lib/job-finder-route-hrefs";

type ListName = "discovery" | "reviewQueue";
const key = (name: ListName) => `nestor.list.${name}.v1`;
const LAST_LIST = "nestor.last-list.v1";

/** Only the default launch can resume a list. Never replay URL actions or bulk selections. */
export function takeLaunchList() {
  try {
    const last = localStorage.getItem(LAST_LIST);
    localStorage.removeItem(LAST_LIST);
    return last === "discovery" || last === "reviewQueue"
      ? JOB_FINDER_ROUTE_PATHS[last]
      : null;
  } catch {
    return null;
  }
}

export function readListView(name: ListName) {
  try {
    const saved = JSON.parse(localStorage.getItem(key(name)) ?? "null") as {
      view: Record<string, unknown>;
      id: number;
      top: number;
      loaded: number;
      sheet: boolean;
    } | null;
    if (
      saved &&
      saved.view &&
      typeof saved.view === "object" &&
      Number.isSafeInteger(saved.id) &&
      saved.id >= 0 &&
      Number.isSafeInteger(saved.loaded) &&
      saved.loaded >= 0 &&
      Number.isFinite(saved.top) &&
      saved.top >= 0 &&
      typeof saved.sheet === "boolean"
    )
      return saved;
  } catch {
    // The default list is always usable when storage is unavailable.
  }
  return null;
}

export function useListContinuity(options: {
  name: ListName;
  initial: ReturnType<typeof readListView>;
  view: object;
  sheet: boolean;
  disabled?: boolean;
  getScroller: () => HTMLElement | null | undefined;
  activeId: number | null;
  activate: (id: number) => void;
  openSheet: () => void;
  list: {
    rows: readonly { id: number }[];
    loading: boolean;
    nextCursor: string | null;
    error: string | null;
    loadMore: () => Promise<void>;
  };
}) {
  const { name, initial, list, getScroller, disabled, activeId, sheet } =
    options;
  const view = JSON.stringify(options.view);
  const pending = useRef(initial);
  const initialView = useRef(view);
  const actions = useRef(options);
  actions.current = options;
  const offset = useRef(0);
  // If the person starts navigating during a longer restore, their choice wins.
  const firstRow = useRef<number | null>(null);
  useEffectWhileKeptRouteShown(() => {
    if (disabled) return;
    try {
      localStorage.setItem(LAST_LIST, name);
      return () => {
        try {
          if (localStorage.getItem(LAST_LIST) === name)
            localStorage.removeItem(LAST_LIST);
        } catch {
          /* Storage can be disabled. */
        }
      };
    } catch {
      return;
    }
  }, [name, disabled]);

  // Wait for real rows from this filtered list before opening any details.
  // Replay the previously loaded prefix through the normal paging machinery.
  useEffect(() => {
    const saved = pending.current;
    if (!saved) return;
    if (disabled || initialView.current !== view) {
      pending.current = null;
      return;
    }
    if (list.loading || list.error) return;
    firstRow.current ??= activeId;
    if (activeId !== firstRow.current && activeId !== saved.id) {
      pending.current = null;
      return;
    }
    if (list.nextCursor && list.rows.length < saved.loaded) {
      void list.loadMore();
      return;
    }
    if (saved.id && !list.rows.some((row) => row.id === saved.id)) {
      pending.current = null;
      return;
    }
    if (saved.id && saved.id !== activeId) {
      actions.current.activate(saved.id);
      return;
    }
    pending.current = null;
    offset.current = saved.top;
    const node = getScroller();
    if (node) node.scrollTop = saved.top;
    if (saved.id && saved.sheet) actions.current.openSheet();
  }, [
    activeId,
    disabled,
    getScroller,
    list.rows,
    list.loading,
    list.error,
    list.nextCursor,
    list.loadMore,
    view,
  ]);

  useEffectWhileKeptRouteShown(() => {
    if (disabled || pending.current || list.error) return;
    // Filters change synchronously. A close before the next read resolves
    // must not restore the previous query or carry its row into the new list.
    if (list.loading) {
      if (JSON.stringify(readListView(name)?.view) === view) return;
      try {
        localStorage.setItem(
          key(name),
          JSON.stringify({
            view: options.view,
            id: 0,
            sheet: false,
            loaded: 0,
            top: 0,
          }),
        );
      } catch {
        /* Storage can be disabled. */
      }
      return;
    }
    const node = getScroller();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      clearTimeout(timer);
      timer = undefined;
      try {
        localStorage.setItem(
          key(name),
          JSON.stringify({
            view: options.view,
            id: activeId ?? 0,
            sheet,
            loaded: list.rows.length,
            top: offset.current,
          }),
        );
      } catch {
        /* Persistence is optional. */
      }
    };
    const onScroll = () => {
      offset.current = node?.scrollTop ?? 0;
      timer ??= setTimeout(save, 120);
    };
    offset.current = node?.scrollTop ?? 0;
    save();
    node?.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", save);
    return () => {
      if (timer) save();
      node?.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", save);
    };
  }, [
    disabled,
    view,
    activeId,
    sheet,
    list.rows.length,
    list.loading,
    list.error,
    name,
    getScroller,
  ]);
}
