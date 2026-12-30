import type { AssistantEntityRef } from "@nestor/contracts";
import { useEffect, useLayoutEffect, useState } from "react";

export function useHeaderBottom(): number {
  const [bottom, setBottom] = useState(56);
  useLayoutEffect(() => {
    const header = document.querySelector<HTMLElement>(
      "[data-job-finder-shell-header]",
    );
    if (!header) return undefined;
    const measure = () =>
      setBottom(Math.max(0, Math.round(header.getBoundingClientRect().bottom)));
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(header);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  return bottom;
}

/** The visible embedded-browser page, which the next message will refer to. */
export function useVisibleBrowserTitle(): string | null {
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    const browser = window.nestor?.browser;
    if (!browser) return undefined;
    const read = (state: Awaited<ReturnType<typeof browser.getState>>) => {
      const tab = state.tabs.find((entry) => entry.id === state.activeTabId);
      const visible =
        tab && state.phase !== "closed" && state.presentation !== "minimized";
      let host: string | null = null;
      try {
        host = tab ? new URL(tab.url).host || null : null;
      } catch {
        host = null;
      }
      setTitle(visible ? tab.title || host : null);
    };
    void browser.getState().then(read, () => undefined);
    return browser.onStateChanged((state) => read(state));
  }, []);
  return title;
}

/**
 * The record the next message would mean by "this" (the open job, resume or
 * application), so the header can name it. Screens publish it lazily, so it
 * is re-read after clicks, keys and navigation while the chat is shown.
 */
export function useFocusLabel(
  peekFocus: (() => AssistantEntityRef | null) | undefined,
  shown: boolean,
  routeKey: string,
): string | null {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    if (!shown || !peekFocus) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      clearTimeout(timer);
      // After the click's own render, when the screen's getter is current.
      timer = setTimeout(() => setLabel(peekFocus()?.label ?? null), 60);
    };
    read();
    document.addEventListener("pointerup", read, true);
    document.addEventListener("keyup", read, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerup", read, true);
      document.removeEventListener("keyup", read, true);
    };
  }, [peekFocus, shown, routeKey]);
  return shown ? label : null;
}

export function useContentWidth(): number {
  const [width, setWidth] = useState(() => {
    if (typeof window === "undefined") return 1440;
    const nav = document.querySelector<HTMLElement>(
      "[data-job-finder-sidebar]",
    );
    const navWidth =
      nav && getComputedStyle(nav).display !== "none"
        ? nav.getBoundingClientRect().width
        : 0;
    return Math.max(0, window.innerWidth - navWidth);
  });
  useLayoutEffect(() => {
    const measure = () => {
      const nav = document.querySelector<HTMLElement>(
        "[data-job-finder-sidebar]",
      );
      const navWidth =
        nav && getComputedStyle(nav).display !== "none"
          ? nav.getBoundingClientRect().width
          : 0;
      setWidth(Math.max(0, window.innerWidth - navWidth));
    };
    measure();
    window.addEventListener("resize", measure);
    const nav = document.querySelector<HTMLElement>(
      "[data-job-finder-sidebar]",
    );
    const observer =
      nav && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    if (nav) observer?.observe(nav);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, []);
  return width;
}
