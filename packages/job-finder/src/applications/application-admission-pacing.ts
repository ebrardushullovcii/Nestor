import type { AiBehaviorPreferenceSchema } from "@nestor/contracts";
import { type ApplicationRow, type JobDetail } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { formatEmployerPacingPauseReason } from "./pacing-and-quota";

export function checkApplicationEmployerPacing(state: {
  behavior: ReturnType<typeof AiBehaviorPreferenceSchema.parse>["applying"];
  applications: ApplicationStore;
  job: JobDetail;
  row: ApplicationRow;
  personSendEarly: boolean;
  queuedInBulk: boolean;
}) {
  const { behavior, applications, job, row, personSendEarly, queuedInBulk } =
    state;

  const employerWeeklyLimit = behavior.maxApplicationsPerEmployerPerWeek;
  const earlyPacing = applications.countEmployerApplicationsInWindow(
    job.company,
    undefined,
    { excludeApplicationId: row.id },
  );
  if (
    !personSendEarly &&
    employerWeeklyLimit !== null &&
    (earlyPacing.submittedCount >= employerWeeklyLimit ||
      (queuedInBulk && earlyPacing.totalCount >= employerWeeklyLimit))
  ) {
    applications.finishPreparation({
      id: row.id,
      attempt: row.attempt,
      state: "stopped",
      error: formatEmployerPacingPauseReason(job.company, employerWeeklyLimit),
    });
    return;
  }
  return { earlyPacing, employerWeeklyLimit };
}
