import {
  applicationPageUrl,
  type ApplicationRow,
  type JobDetail,
  type SiteQuotaCooldown,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { formatSiteQuotaPauseReason } from "../queue/pacing-and-quota";

export function checkApplicationSiteQuota(state: {
  job: JobDetail;
  applications: ApplicationStore;
  row: ApplicationRow;
  personSendEarly: boolean;
  queuedInBulk: boolean;
}) {
  const { job, applications, row, personSendEarly, queuedInBulk } = state;

  const earlyTargetOrigin = URL.parse(applicationPageUrl(job))?.origin ?? null;
  const earlyCandidateOrigins = [
    ...(earlyTargetOrigin ? [earlyTargetOrigin] : []),
    ...applications.originsForApplications([row.id]),
  ];
  let earlySiteCooldown: SiteQuotaCooldown | null = null;
  for (const candidateOrigin of earlyCandidateOrigins) {
    const match = applications.getActiveSiteQuotaCooldown(candidateOrigin, {
      company: job.company,
    });
    if (match) {
      earlySiteCooldown = match;
      break;
    }
  }
  if (
    !personSendEarly &&
    earlySiteCooldown &&
    (queuedInBulk ||
      Date.parse(row.queuedAt) <= Date.parse(earlySiteCooldown.recordedAt))
  ) {
    applications.pauseRunningForSiteQuota(
      row.id,
      row.attempt,
      formatSiteQuotaPauseReason(earlySiteCooldown),
    );
    return;
  }
  return { earlySiteCooldown };
}
