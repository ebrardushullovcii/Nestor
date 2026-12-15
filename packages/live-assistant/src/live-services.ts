import type {
  LiveAssistantEvent,
  LiveAssistantSettings,
} from "@nestor/contracts";
import type { LiveAssistantStore } from "@nestor/db";

/** What every part of the core shares: storage, the event stream, time and ids. */
export interface LiveServices {
  readonly store: LiveAssistantStore;
  readonly emit: (event: LiveAssistantEvent) => void;
  readonly settings: () => LiveAssistantSettings;
  /** Milliseconds since the epoch. */
  readonly clock: () => number;
  readonly newId: () => string;
}

export const isoAt = (ms: number): string => new Date(ms).toISOString();

export function servicesFor(
  deps: {
    store: LiveAssistantStore;
    clock?: (() => number) | undefined;
    newId?: (() => string) | undefined;
  },
  listeners: ReadonlySet<(event: LiveAssistantEvent) => void>,
  settings: () => LiveAssistantSettings,
): LiveServices {
  return {
    store: deps.store,
    emit: (event) => listeners.forEach((listener) => listener(event)),
    settings,
    clock: deps.clock ?? Date.now,
    newId: deps.newId ?? (() => globalThis.crypto.randomUUID()),
  };
}
