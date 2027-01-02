import type {
  CompanionBrowserRuntimeOptions,
  CompanionBrowserRuntime,
} from "./runtime/companion-options";

import { createCompanionState } from "./runtime/companion-state";

import { createSessionMethods } from "./runtime/session-methods";
import { createReadingMethods } from "./runtime/reading-methods";
import { createTaskPageMethods } from "./runtime/task-page-methods";
import { createFlowMethods } from "./runtime/flow-methods";
import { createPageMethods } from "./runtime/page-methods";

export function createCompanionBrowserRuntime(
  options: CompanionBrowserRuntimeOptions,
): CompanionBrowserRuntime {
  const runtime = createCompanionState(options);
  return {
    ...createSessionMethods(runtime),
    ...createReadingMethods(runtime),
    ...createTaskPageMethods(runtime),
    ...createFlowMethods(runtime),
    ...createPageMethods(runtime),
  };
}
