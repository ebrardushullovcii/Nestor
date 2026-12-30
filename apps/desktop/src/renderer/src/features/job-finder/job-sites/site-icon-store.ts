import {
  SITE_ICONS_MAX_PER_REQUEST,
  type SiteIconsBridge,
} from "@nestor/contracts";

/** Deduplicate reads within a tick. Only a returned icon is a cache hit. */
export function createSiteIconStore(bridge: () => SiteIconsBridge | undefined) {
  const icons = new Map<string, string>();
  const watched = new Set<string>();
  const queued = new Set<string>();
  const listeners = new Set<() => void>();
  let watching = false;
  let flushing = false;

  async function flush() {
    flushing = true;
    try {
      while (queued.size) {
        const origins = [...queued].slice(0, SITE_ICONS_MAX_PER_REQUEST);
        for (const origin of origins) queued.delete(origin);
        let found;
        try {
          found = await bridge()?.get({ urls: origins });
        } catch {
          continue; // A later mount or cache update can ask again.
        }
        if (!found) continue;
        let changed = false;
        for (const [origin, dataUrl] of Object.entries(found.icons)) {
          if (icons.get(origin) === dataUrl) continue;
          icons.set(origin, dataUrl);
          changed = true;
        }
        if (changed) for (const listener of listeners) listener();
      }
    } finally {
      flushing = false;
    }
  }

  function queue(origin: string) {
    if (!queued.size && !flushing) queueMicrotask(() => void flush());
    queued.add(origin);
  }

  return {
    get: (origin: string) => icons.get(origin) ?? null,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ask(origin: string) {
      const icon = bridge();
      if (!icon) return;
      watched.add(origin);
      if (!watching) {
        icon.onChanged(() => {
          for (const site of watched) queue(site);
        });
        watching = true;
      }
      if (!icons.has(origin)) queue(origin);
    },
  };
}
