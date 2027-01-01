import type { RefObject } from "react";
import { useEffect, useRef } from "react";
import { JOB_FINDER_ROUTE_PATHS } from "../../shared/navigation/job-finder-route-hrefs";
import { useEffectWhileKeptRouteShown } from "../../shared/layout/kept-route-visibility";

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

type ListView = {
  view: Record<string, unknown>;
  id: number;
  top: number;
  loaded: number;
  sheet: boolean;
};

function slot(name: ListName, view: ListView["view"]) {
  if (name === "reviewQueue")
    return view.tab === "resume" ? "resume" : "shortlisted";
  return view.stage === "hidden" || view.stage === "shortlisted"
    ? view.stage
    : "found";
}

function validView(saved: ListView | undefined): saved is ListView {
  return Boolean(
    saved &&
    saved.view &&
    typeof saved.view === "object" &&
    !Array.isArray(saved.view) &&
    Number.isSafeInteger(saved.id) &&
    saved.id >= 0 &&
    Number.isSafeInteger(saved.loaded) &&
    saved.loaded >= 0 &&
    Number.isFinite(saved.top) &&
    saved.top >= 0 &&
    typeof saved.sheet === "boolean",
  );
}

// Keep the current view at the original key for upgrades. Retain at most one
// position for each other tab, never a growing history of filters or actions.
function positions(name: ListName) {
  const tabs = new Map<string, ListView>();
  try {
    const data = JSON.parse(localStorage.getItem(key(name)) ?? "null") as
      | (ListView & { others?: ListView[] })
      | null;
    if (!data) return tabs;
    const { others, ...current } = data;
    if (validView(current)) tabs.set(slot(name, current.view), current);
    if (!Array.isArray(others)) return tabs;
    for (const saved of others) {
      if (!validView(saved)) continue;
      const tab = slot(name, saved.view);
      if (!tabs.has(tab)) tabs.set(tab, saved);
    }
  } catch {
    // The default list is always usable when storage is unavailable.
  }
  return tabs;
}

export function readListView(name: ListName): ListView | null {
  return positions(name).values().next().value ?? null;
}

function writeListView(name: ListName, current: ListView) {
  const others = positions(name);
  others.delete(slot(name, current.view));
  try {
    localStorage.setItem(
      key(name),
      JSON.stringify({ ...current, others: [...others.values()] }),
    );
  } catch {
    // Persistence is optional.
  }
}

export function useListContinuity(options: {
  name: ListName;
  initial: ReturnType<typeof readListView>;
  view: ListView["view"];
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
  const tab = slot(name, options.view);
  const previousTab = useRef(tab);
  const initialView = useRef(view);
  const actions = useRef(options);
  actions.current = options;
  const offset = useRef(0);
  // If the person starts navigating during a longer restore, their choice wins.
  const firstRow = useRef<number | null>(null);
  useRememberLastList(name, disabled);

  // Wait for real rows from this filtered list before opening any details.
  // Replay the previously loaded prefix through the normal paging machinery.
  useEffect(() => {
    if (tab !== previousTab.current) {
      previousTab.current = tab;
      firstRow.current = null;
      initialView.current = view;
      pending.current = tabRestorePosition(name, tab, view);
    }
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
    if (savedRowMissing(saved.id, list.rows)) {
      pending.current = null;
      return;
    }
    if (saved.id && saved.id !== activeId) {
      actions.current.activate(saved.id);
      return;
    }
    pending.current = null;
    restoreListScroll(saved.top, getScroller(), offset);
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
    name,
    tab,
    view,
  ]);

  useEffectWhileKeptRouteShown(() => {
    if (disabled || pending.current || list.error) return;
    // Filters change synchronously. A close before the next read resolves
    // must not restore the previous query or carry its row into the new list.
    if (list.loading) {
      if (JSON.stringify(readListView(name)?.view) === view) return;
      writeListView(name, {
        view: options.view,
        id: 0,
        sheet: false,
        loaded: 0,
        top: 0,
      });
      return;
    }
    const node = getScroller();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      clearTimeout(timer);
      timer = undefined;
      writeListView(name, {
        view: options.view,
        id: activeId ?? 0,
        sheet,
        loaded: list.rows.length,
        top: offset.current,
      });
    };
    const onScroll = () => {
      offset.current = node?.scrollTop ?? 0;
      timer ??= setTimeout(save, 120);
    };
    offset.current = node?.scrollTop ?? 0;
    save();
    node?.addEventListener("scroll", onScroll, { passive: true });
    const onPageHide = () => {
      // The final native scroll event may still be queued on shutdown.
      offset.current = node?.scrollTop ?? offset.current;
      save();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      if (timer) save();
      node?.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", onPageHide);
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

function useRememberLastList(name: ListName, disabled: boolean | undefined) {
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
}
function savedRowMissing(id: number, rows: readonly { id: number }[]) {
  return id !== 0 && !rows.some((row) => row.id === id);
}
function tabRestorePosition(name: ListName, tab: string, view: string) {
  const position = positions(name).get(tab);
  // Switching tabs never opens a sheet or replays an old filter.
  return position && JSON.stringify(position.view) === view
    ? { ...position, sheet: false }
    : null;
}
function restoreListScroll(
  top: number,
  node: HTMLElement | null | undefined,
  offset: RefObject<number>,
) {
  // If the person already scrolled while saved rows were replaying,
  // keep their live scroll position instead of yanking them back.
  if (node && node.scrollTop > 0 && top === 0) {
    offset.current = node.scrollTop;
  } else {
    offset.current = top;
    if (node) node.scrollTop = top;
  }
}
