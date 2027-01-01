import {
  JobSiteProfileStateSchema,
  type JobSiteProfileReport,
  type JobSiteProfileState,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import type { createSiteReads } from "./job-site-reads";

/** What a check learned about signing in to a site. */
export function createSiteProfiles(
  store: JobStore,
  {
    changed,
    get,
  }: { changed: () => void; get: ReturnType<typeof createSiteReads>["get"] },
) {
  const { sql } = store;

  function setSiteProfile(
    id: number,
    expectedUrl: string,
    state: JobSiteProfileState,
  ) {
    const updated = sql(
      "UPDATE job_sites SET site_profile_json = ? WHERE id = ? AND url = ?",
    ).run(
      JSON.stringify(JobSiteProfileStateSchema.parse(state)),
      id,
      expectedUrl,
    );
    if (updated.changes) changed();
    return Boolean(updated.changes);
  }

  return {
    setSiteProfile,
    /** A board may be set up from Job sites or as part of a selected job.
     * Read the current row in the same transaction. An Apply report never
     * stops an explicit setup, and a late reply can't follow a URL edit. */
    recordSiteProfile(
      id: number,
      expectedUrl: string,
      input: {
        report: JobSiteProfileReport;
        originalFileName: string | null;
        intendedEmail?: string | null;
      } & ({ during: "setup"; startedAt: string } | { during: "application" }),
    ) {
      return store.transaction(() => {
        const site = get(id);
        if (site?.url !== expectedUrl) return null;
        const prior = site.siteProfile;
        if (
          input.during === "setup" &&
          (prior?.status !== "running" || prior.startedAt !== input.startedAt)
        )
          return null;
        const reportedAt = new Date(
          Math.max(
            Date.now(),
            prior?.reportedAt ? Date.parse(prior.reportedAt) + 1 : 0,
          ),
        ).toISOString();
        const running =
          input.during === "application" && prior?.status === "running";
        const { report } = input;
        const state: JobSiteProfileState = {
          status: running ? "running" : "finished",
          startedAt:
            input.during === "setup"
              ? input.startedAt
              : running
                ? prior.startedAt
                : reportedAt,
          reportedAt,
          reportedDuring: input.during,
          intendedEmail: input.intendedEmail ?? null,
          reviewedAt: null,
          creationReportedAt:
            prior?.creationReportedAt ??
            (report.account === "created" ? reportedAt : null),
          originalFileName:
            report.resume === "uploaded" ? input.originalFileName : null,
          report,
          error: null,
        };
        const saved = setSiteProfile(id, expectedUrl, state);
        if (
          saved &&
          (report.account === "created" || report.account === "signed_in")
        ) {
          sql(
            "UPDATE job_sites SET sign_in_state = 'signed_in' WHERE id = ? AND url = ? AND sign_in_state <> 'signed_in'",
          ).run(id, expectedUrl);
        }
        return saved ? state : null;
      });
    },
    reviewSiteProfile(id: number, reportedAt: string) {
      return store.transaction(() => {
        const site = get(id);
        const prior = site?.siteProfile;
        if (!site || !prior?.report || prior.reportedAt !== reportedAt)
          return false;
        return (
          prior.reviewedAt !== null ||
          setSiteProfile(id, site.url, {
            ...prior,
            reviewedAt: new Date().toISOString(),
          })
        );
      });
    },
    /** Only the owning desktop process calls this, once on startup. A read
     * from another process must never stop an account setup in progress. */
    interruptSiteProfiles() {
      const result = sql(`UPDATE job_sites
        SET site_profile_json = json_set(site_profile_json, '$.status', 'stopped')
        WHERE site_profile_json IS NOT NULL AND json_extract(site_profile_json, '$.status') = 'running'`).run();
      if (result.changes) changed();
      return Number(result.changes);
    },
  };
}
