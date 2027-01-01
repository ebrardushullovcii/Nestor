import type {
  ApplyWriteResult,
  SubmissionFieldAction,
} from "@nestor/contracts";
import type { ApplyRun } from "./apply-run";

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
