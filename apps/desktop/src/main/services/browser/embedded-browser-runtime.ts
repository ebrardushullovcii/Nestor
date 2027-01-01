import type { BrowserSessionRuntime } from "@nestor/browser-runtime";

import type { EmbeddedBrowser } from "./embedded-browser";

import { createActivityState } from "./activity/activity-state";
import { connectPreparedForms } from "./activity/prepared-form-sync";

import { createSessionMethods } from "./activity/session-methods";
import { createTaskMethods } from "./activity/task-methods";
import { createFlowMethods } from "./activity/flow-methods";
import {
  createPageMethods,
  createOptionalPageMethods,
} from "./activity/page-methods";

/**
 * Desktop activity/lifecycle adapter; workflow and authority remain in the
 * runtime. When a run stops because only the user can continue (sign-in, a
 * human-verification challenge), the browser keeps that page and asks for
 * attention so the launcher can show it; the runtime never enters credentials.
 */
export function withEmbeddedBrowserActivity(
  runtime: BrowserSessionRuntime,
  browser: EmbeddedBrowser,
): BrowserSessionRuntime {
  const activity = createActivityState(runtime, browser);
  connectPreparedForms(activity);
  return {
    ...activity.runtime,
    ...createSessionMethods(activity),
    ...createTaskMethods(activity),
    ...createFlowMethods(activity),
    ...createPageMethods(activity),
    ...createOptionalPageMethods(activity),
  };
}
