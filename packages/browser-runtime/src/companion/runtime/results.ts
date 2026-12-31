import {
  ApplyExecutionResultSchema,
  type ApplyExecutionResult,
} from "@nestor/contracts";

import type { Binding, CompanionState } from "./companion-state";

export function paused(detail: string): ApplyExecutionResult {
  return ApplyExecutionResultSchema.parse({
    state: "paused",
    summary: "Application paused",
    detail,
    submittedAt: null,
    outcome: null,
    nextActionLabel: "Try again",
  });
}

export function stopped(detail: string): ApplyExecutionResult {
  return {
    ...paused(detail),
    summary: detail,
    state: "cancelled",
    nextActionLabel: null,
  };
}

export function withCommandHistory(
  runtime: CompanionState,
  binding: Binding,
  result: ApplyExecutionResult,
): ApplyExecutionResult {
  const timeouts = binding.timeouts.splice(0);
  const last = timeouts.at(-1);
  if (!last) return result;
  return {
    ...result,
    checkpoints: [...timeouts, ...result.checkpoints],
    ...(result.state === "failed" || result.state === "paused"
      ? {
          companionCommandTimeout: last.detail,
          // A site step is shown to the person. Keep command diagnostics
          // in its checkpoints, separate from the site's instructions.
          detail:
            result.state === "paused" || result.detail === last.detail
              ? result.detail
              : result.detail + " " + last.detail,
        }
      : {}),
  };
}
