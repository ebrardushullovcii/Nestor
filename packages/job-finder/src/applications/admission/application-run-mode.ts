import type {
  ApplicationAutomationMode,
  ApplicationRow,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { ApplicationServiceDeps } from "./application-service-deps";

export function createApplicationRunMode({
  applications,
  deps,
}: {
  applications: ApplicationStore;
  deps: ApplicationServiceDeps;
}) {
  async function modeFor(
    row: ApplicationRow,
  ): Promise<ApplicationAutomationMode | null> {
    const instruction = applications.instructionFor(row.id);
    const requested = instruction
      ? await deps.instructionMode?.({ ...instruction, jobId: row.jobId })
      : row.mode;
    if (!requested) return null;
    if (requested !== "autonomous_submit") return requested;
    // A queued attempt may predate a change in Settings or a long resume write.
    const { settings } = await deps.readInputs();
    return row.mode === "autonomous_submit" &&
      settings.applicationAutomationMode === "autonomous_submit"
      ? "autonomous_submit"
      : "confirm_before_submit";
  }
  return { modeFor };
}
