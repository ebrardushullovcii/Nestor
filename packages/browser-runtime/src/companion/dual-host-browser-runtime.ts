import type {
  DualHostBrowserRuntimeOptions,
  DualHostBrowserRuntime,
} from "./dual-host/dual-host-options";

import { createHostRouter } from "./dual-host/host-router";
import { createOptionalReadingMethods } from "./dual-host/reading-methods";
import { createOptionalTaskPageMethods } from "./dual-host/task-page-methods";
import { createSessionMethods } from "./dual-host/session-methods";
import { createFlowMethods } from "./dual-host/flow-methods";
import { createPageMethods } from "./dual-host/page-methods";

export function createDualHostBrowserRuntime(
  options: DualHostBrowserRuntimeOptions,
): DualHostBrowserRuntime {
  const router = createHostRouter(options);
  return {
    ...router.builtIn,
    ...createOptionalReadingMethods(router),
    ...createOptionalTaskPageMethods(router),
    ...createSessionMethods(router),
    ...createFlowMethods(router),
    ...createPageMethods(router),
  };
}
