import type { ApplicationRow } from "@nestor/contracts";
import type { ApplicationAttemptDependencies } from "./application-attempt-dependencies";
import { prepareApplicationAttempt } from "../preparation/application-attempt-preparation";
import { createApplicationAttemptProgress } from "./application-attempt-progress";
import { executePreparedApplicationAttempt } from "./application-attempt-execution";
import { finalizeApplicationAttempt } from "./application-attempt-finalization";

export function createApplicationAttemptRun(
  ports: ApplicationAttemptDependencies,
) {
  async function runAttempt(row: ApplicationRow, signal: AbortSignal) {
    const prepared = await prepareApplicationAttempt({ row, signal }, ports);
    if (!prepared) return;
    const progress = createApplicationAttemptProgress(
      { row, signal },
      ports,
      prepared,
    );
    const executed = await executePreparedApplicationAttempt(
      { row, signal },
      ports,
      prepared,
      progress,
    );
    await finalizeApplicationAttempt({ row, signal }, ports, prepared, {
      progress,
      executed,
    });
  }
  function run(row: ApplicationRow, signal: AbortSignal): Promise<void> {
    return runAttempt(row, signal);
  }
  return { run };
}
