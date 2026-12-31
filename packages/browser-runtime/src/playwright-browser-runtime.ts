import { BOT_CHECK_CHALLENGE_SELECTOR } from "./runtime/browser-agent";
import type { BrowserSessionRuntime } from "./runtime-types";
import type { BrowserAgentRuntimeOptions } from "./runtime/runtime-options";
import { createRuntimeState } from "./runtime/runtime-state";
import { createSessionMethods } from "./runtime/session-methods";
import { createTaskPageMethods } from "./runtime/task-page-methods";
import { createDiscoveryMethods } from "./runtime/discovery-methods";
import { createSavedFormMethods } from "./runtime/saved-form-methods";
import { createApplicationPageMethods } from "./runtime/application-page-methods";
import { createApplicationFlowMethods } from "./runtime/application-flow-methods";

export const DISCOVERY_BOT_CHECK_CHALLENGE_SELECTOR =
  BOT_CHECK_CHALLENGE_SELECTOR;

export function createBrowserAgentRuntime(
  options: BrowserAgentRuntimeOptions,
): BrowserSessionRuntime {
  const runtime = createRuntimeState(options);
  return {
    ...createSessionMethods(runtime),
    ...createTaskPageMethods(runtime),
    ...createDiscoveryMethods(runtime),
    ...createSavedFormMethods(runtime),
    ...createApplicationPageMethods(runtime),
    ...createApplicationFlowMethods(runtime),
  };
}
