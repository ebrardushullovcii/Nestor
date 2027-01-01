import type { ApplyAgentConfig } from "../types";
import type { ApplyRun } from "./apply-run";
import type {
  ApplyWriteResult,
  SubmissionFieldAction,
} from "@nestor/contracts";

/** The run's settings, with browser hands that remember which kind of write is under way. */
export function createRunConfig(
  run: Pick<ApplyRun, "input" | "signal" | "hands" | "documentCatalog"> &
    Parameters<typeof withFieldAction>[0] & {
      latestSelectResult: ApplyRun["latestSelectResult"];
    },
): ApplyAgentConfig {
  return {
    ...run.input,
    signal: run.signal,
    hands: {
      ...run.hands,
      fillText: (...args) =>
        withFieldAction(run, "type", () => run.hands.fillText(...args)),
      chooseOption: (...args) =>
        withFieldAction(run, "select", async () => {
          const result = await run.hands.chooseOption(...args);
          run.latestSelectResult = result;
          return result;
        }),
      ...(run.hands.selectOption
        ? {
            selectOption: (...args) =>
              withFieldAction(run, "select", async () => {
                const result = await run.hands.selectOption!(...args);
                run.latestSelectResult = result;
                return result;
              }),
          }
        : {}),
      setToggle: (...args) =>
        withFieldAction(run, "set_checkbox", () =>
          run.hands.setToggle(...args),
        ),
      uploadFile: (...args) =>
        withFieldAction(run, "upload", () => run.hands.uploadFile(...args)),
    },
    sources: {
      ...run.input.sources,
      applicationAutomationMode: run.input.authority.mode,
      documents: run.documentCatalog,
      taskInstructions:
        run.input.application.instructions ??
        run.input.sources.taskInstructions,
    },
  };
}

// Outer silence bound for waits the model transport does not manage (cleanup,
// a client without a streamed transport). Once a streamed request starts, the
// transport owns liveness: 90s without model progress on reasoning-summary
// streams reconnects the turn even while SSE heartbeats keep the socket busy
// (ai-providers REASONING_SUMMARY_MODEL_PROGRESS_IDLE_TIMEOUT_MS).
export const APPLY_MODEL_IDLE_TIMEOUT_MS = 300_000;

export function readLatestSelectResult(run: ApplyRun): ApplyWriteResult | null {
  return run.latestSelectResult;
}

export async function withFieldAction<T>(
  run: ApplyRun,
  action: SubmissionFieldAction,
  write: () => Promise<T>,
): Promise<T> {
  run.activeFieldAction = action;
  try {
    return await write();
  } finally {
    run.activeFieldAction = undefined;
  }
}
