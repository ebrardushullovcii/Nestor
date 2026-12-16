// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { readListView, useListContinuity } from "./use-list-continuity";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
function start(
  name: "discovery" | "reviewQueue",
  tab: string,
  available = rows,
) {
  const node = document.createElement("div");
  const getScroller = () => node;
  const loadMore = vi.fn(async () => {});
  const openSheet = vi.fn();
  const hook = renderHook(
    ({ tab, page, nextCursor, text }) => {
      const [initial] = useState(() => readListView(name));
      const [activeId, activate] = useState(1);
      useListContinuity({
        name,
        initial,
        getScroller,
        activeId,
        activate,
        openSheet,
        sheet: false,
        view: name === "discovery" ? { stage: tab, text } : { tab, text },
        list: { rows: page, loading: false, error: null, loadMore, nextCursor },
      });
      return { activeId, activate };
    },
    {
      initialProps: {
        tab,
        page: available,
        nextCursor: null as string | null,
        text: "",
      },
    },
  );
  return {
    ...hook,
    node,
    loadMore,
    openSheet,
    show: (
      tab: string,
      page = rows,
      nextCursor: string | null = null,
      text = "",
    ) => hook.rerender({ tab, page, nextCursor, text }),
  };
}

it.each([
  ["discovery", "found", "hidden"],
  ["reviewQueue", "shortlisted", "resume"],
] as const)(
  "restores each %s tab's row and viewport after restart",
  (name, first, second) => {
    const original = start(name, first);
    act(() => original.result.current.activate(2));
    original.node.scrollTop = 128;
    fireEvent.scroll(original.node);
    original.show(second);
    act(() => original.result.current.activate(3));
    original.node.scrollTop = 459;
    fireEvent(window, new Event("pagehide"));
    original.unmount();

    const fresh = start(name, second);
    expect(fresh.result.current.activeId).toBe(3);
    expect(fresh.node.scrollTop).toBe(459);
    fresh.show(first, rows.slice(0, 1), "more");
    expect(fresh.loadMore).toHaveBeenCalledOnce();
    fresh.show(first);
    expect(fresh.result.current.activeId).toBe(2);
    expect(fresh.node.scrollTop).toBe(128);
    expect(fresh.openSheet).not.toHaveBeenCalled();
    fresh.show(second, rows, null, "new filter");
    expect(fresh.result.current.activeId).toBe(2);
  },
);

it("does not open a missing job or reuse its viewport on a shorter list", () => {
  const before = start("discovery", "found");
  act(() => before.result.current.activate(3));
  before.node.scrollTop = 100;
  fireEvent.scroll(before.node);
  before.unmount();
  const after = start("discovery", "found", rows.slice(0, 2));
  expect(after.result.current.activeId).toBe(1);
  expect(after.node.scrollTop).toBe(0);
  expect(readListView("discovery")?.id).toBe(1);
});

it("ignores malformed storage and a different query chosen before paging finishes", () => {
  localStorage.setItem("nestor.list.discovery.v1", "{");
  expect(readListView("discovery")).toBeNull();
  const original = start("discovery", "found");
  act(() => original.result.current.activate(3));
  original.show("hidden");
  act(() => original.result.current.activate(1));
  original.unmount();
  const fresh = start("discovery", "hidden");
  fresh.show("found", rows.slice(0, 1), "more");
  fresh.show("found", rows, null, "new filter");
  expect(fresh.result.current.activeId).toBe(1);
});
