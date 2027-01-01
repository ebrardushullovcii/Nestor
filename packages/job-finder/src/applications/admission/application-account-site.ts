import { parseUsageSiteId } from "@nestor/ai-providers";
import {
  intendedAccountEmail,
  siteHostKey,
  type ApplicationResumeArtifact,
  type CandidateProfile,
  type JobDetail,
  type JobSite,
  type JobSiteProfileReport,
} from "@nestor/contracts";
import { createJobSitesStore, type JobStore } from "@nestor/db/job-store";
import { originalProfileResume } from "../../applying/preparation/agent-application-preparation";

export function createApplicationAccountSite({ jobs }: { jobs: JobStore }) {
  function sourceFor(job: JobDetail): JobSite | null {
    const target = job.applyUrl ?? job.url;
    const sighting =
      job.sightings.find((row) => (row.applyUrl ?? row.url) === target) ??
      job.sightings.find((row) => row.url === job.url);
    const siteId = parseUsageSiteId(sighting?.sourceId);
    return siteId ? createJobSitesStore(jobs).get(siteId) : null;
  }

  /** The saved source whose account and profile this application reuses:
   * the board the job was found on when the application happens there,
   * otherwise a saved site with a reported account on the application's
   * host (a job saved from an open page, or found on another board). */
  function accountSiteFor(
    job: JobDetail,
    sighted: JobSite | null,
  ): JobSite | null {
    const target = job.applyUrl ?? job.url;
    const host = siteHostKey(target);
    if (sighted && host && siteHostKey(sighted.url) === host) return sighted;
    return createJobSitesStore(jobs).findAccountSiteForUrl(target) ?? sighted;
  }

  function siteProfileFor(
    site: JobSite | null,
    artifact: ApplicationResumeArtifact,
    profile: CandidateProfile,
    signal: AbortSignal,
  ) {
    if (!site) return undefined;
    const original =
      artifact.source === "original_upload"
        ? undefined
        : originalProfileResume(profile.baseResume);
    return {
      label: site.label,
      url: site.url,
      original,
      save: (report: JobSiteProfileReport, uploadedDocumentId?: string) => {
        signal.throwIfAborted();
        const originalFileName =
          original && uploadedDocumentId === original.id
            ? original.fileName
            : artifact.source === "original_upload" &&
                (!uploadedDocumentId ||
                  uploadedDocumentId === `document_resume_${artifact.id}`)
              ? artifact.fileName
              : null;
        return Boolean(
          createJobSitesStore(jobs).recordSiteProfile(site.id, site.url, {
            during: "application",
            intendedEmail: intendedAccountEmail(profile),
            originalFileName,
            report,
          }),
        );
      },
    };
  }
  return { sourceFor, accountSiteFor, siteProfileFor };
}
