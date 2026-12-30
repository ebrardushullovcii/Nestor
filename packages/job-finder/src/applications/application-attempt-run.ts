import type { ApplicationRow } from "@nestor/contracts";
import type { ApplicationAttemptDependencies } from "./application-attempt-dependencies";
import { runApplicationSteps } from "./application-step-runner";
import { prepareApplicationAttempt } from "./application-attempt-preparation";
import { createApplicationAttemptProgress } from "./application-attempt-progress";
import { executePreparedApplicationAttempt } from "./application-attempt-execution";
import { finalizeApplicationAttempt } from "./application-attempt-finalization";

export function createApplicationAttemptRun(
  ports: ApplicationAttemptDependencies,
) {
  function* runAttempt(row: ApplicationRow, signal: AbortSignal) {
    const prepared = yield* prepareApplicationAttempt({ row, signal }, ports);
    if (!prepared) return;
    const progress = createApplicationAttemptProgress(
      { row, signal },
      ports,
      prepared,
    );
    const executed = yield* executePreparedApplicationAttempt(
      { row, signal },
      ports,
      prepared,
      progress,
    );
    yield* finalizeApplicationAttempt({ row, signal }, ports, prepared, {
      progress,
      executed,
    });
  }
  function run(row: ApplicationRow, signal: AbortSignal): Promise<void> {
    return runApplicationSteps(runAttempt(row, signal));
  }
  return { run };
}
