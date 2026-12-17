import { createElement, lazy, useState } from "react";
import type { ComponentType } from "react";

/** Loads a screen's chunk once and remembers it, so later mounts render at once. */
export function createSharedRouteLoader<T>(load: () => Promise<T>) {
  let promise: Promise<T> | null = null;
  const loader = Object.assign(
    () => {
      promise ??= load().then((module) => {
        loader.loaded = module;
        return module;
      });
      return promise;
    },
    { loaded: null as T | null },
  );
  return loader;
}

/**
 * A lazy screen that renders at once when its code has already arrived (the
 * idle preload below). `React.lazy` suspends on its first render even then,
 * and React keeps a fallback it revealed for about 300 ms, so a preloaded
 * screen still opened ~340 ms after the click. The choice is made once per
 * mount, so a screen never swaps component type under its own state.
 */
export function lazyScreen<P extends object>(
  loader: ReturnType<
    typeof createSharedRouteLoader<{ default: ComponentType<P> }>
  >,
): ComponentType<P> {
  const Lazy = lazy(loader) as unknown as ComponentType<P>;
  return function LazyScreen(props: P) {
    const [Screen] = useState<ComponentType<P>>(
      () => loader.loaded?.default ?? Lazy,
    );
    return createElement(Screen, props);
  };
}

/**
 * Fetch screens in the background only while their workspace is mounted.
 * Return the cleanup for the workspace effect.
 */
export function preloadWhenIdle(
  loaders: ReadonlyArray<() => Promise<unknown>>,
) {
  if (import.meta.env.MODE === "test" || typeof window === "undefined") return;
  const preload = () => {
    for (const load of loaders) void load().catch(() => undefined);
  };
  // An idle frame often arrives before the user can switch modules.
  // Give them the first two seconds of startup. Visiting a route still
  // invokes its loader directly, and later mounts can preload immediately.
  let idle: number | undefined;
  const timer = window.setTimeout(
    () => {
      if (typeof window.requestIdleCallback === "function")
        idle = window.requestIdleCallback(preload, { timeout: 2000 });
      else preload();
    },
    Math.max(0, 2000 - performance.now()),
  );
  return () => {
    window.clearTimeout(timer);
    if (idle !== undefined) window.cancelIdleCallback(idle);
  };
}
