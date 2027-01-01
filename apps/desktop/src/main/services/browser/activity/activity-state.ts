import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { JobSource } from "@nestor/contracts";
import type { EmbeddedBrowser } from "../embedded-browser";

/** The browser runtime, the in-app browser it runs in, and the forms being kept in step between them. */
export function createActivityState(
  runtime: BrowserSessionRuntime,
  browser: EmbeddedBrowser,
) {
  const applicationSources = new Map<string, JobSource>();
  const applicationReclaimChecks = new Map<string, () => boolean>();
  const nativeFormSyncInFlight = new Map<string, Promise<void>>();
  const nativeFormSyncDirty = new Set<string>();
  const missingTab = {
    available: false,
    credentials: [],
    message: "The owned account tab is unavailable.",
  };
  return {
    runtime,
    browser,
    applicationSources,
    applicationReclaimChecks,
    nativeFormSyncInFlight,
    nativeFormSyncDirty,
    missingTab,
  };
}

export type ActivityState = ReturnType<typeof createActivityState>;
