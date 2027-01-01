import { BOT_CHECK_CHALLENGE_SELECTOR } from "./discovery/browser-agent";
import type { BrowserSessionRuntime } from "../shared/runtime-types";
import type { BrowserAgentRuntimeOptions } from "./runtime-options";
import { createRuntimeState } from "./playwright-runtime-state";
import { createSessionMethods } from "./chrome-session/session-methods";
import { createTaskPageMethods } from "./application-pages/task-page-methods";
import { createDiscoveryMethods } from "./discovery/discovery-methods";
import { createSavedFormMethods } from "./application-pages/saved-form-methods";
import { createApplicationPageMethods } from "./application-pages/application-page-methods";
import { createApplicationFlowMethods } from "./application-flow-methods";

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
