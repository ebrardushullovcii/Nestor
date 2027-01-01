import type { NeedsYouCounts } from "@nestor/contracts";
import type { JobStore } from "../../shared/store";

// Read reminders from the current report. Reviewing, replacing or removing
// it cannot leave a detached task. Apply has its own handoff on the job.
export const SITE_PROFILE_STEP = `
  site_profile_json IS NOT NULL
  AND json_extract(site_profile_json, '$.status') = 'finished'
  AND json_extract(site_profile_json, '$.reportedAt') IS NOT NULL
  AND json_extract(site_profile_json, '$.reportedDuring') IS NOT 'application'
  AND json_extract(site_profile_json, '$.reviewedAt') IS NULL
  AND (json_extract(site_profile_json, '$.report.account') = 'sign_in_needed'
    OR json_extract(site_profile_json, '$.report.personStep') IS NOT NULL)`;

export function readSiteProfileSteps(store: JobStore) {
  return store
    .sql(
      `SELECT id AS siteId, label,
      CASE WHEN json_extract(site_profile_json, '$.report.account') = 'sign_in_needed'
        THEN 'sign_in' ELSE 'details' END AS kind,
      -- A sign-in without its own instruction reads as one; remaining holds
      -- field labels such as "Sign-in", not instructions.
      COALESCE(json_extract(site_profile_json, '$.report.personStep'),
        'Sign in on the job site to continue setup.') AS instruction,
      json_extract(site_profile_json, '$.reportedAt') AS reportedAt
    FROM job_sites WHERE ${SITE_PROFILE_STEP}
    ORDER BY label, id`,
    )
    .all() as NonNullable<NeedsYouCounts["siteProfileSteps"]>;
}
