import { JobSiteProfileStateSchema, type JobSite } from "@nestor/contracts";

// A site needs attention when searching it fails or its account setup waits
// on something: failed, a sign-in, an incomplete profile or an unreviewed
// step for the person. The card's warning states, so the filter, the Job
// sites banner and the rows agree. (A signed-out site already has
// needs_sign_in health.)
export const NEEDS_ATTENTION = `(attention = 1 OR (site_profile_json IS NOT NULL AND (
  json_extract(site_profile_json, '$.status') = 'failed'
  OR (json_extract(site_profile_json, '$.status') <> 'running' AND (
    json_extract(site_profile_json, '$.report.account') = 'sign_in_needed'
    OR json_extract(site_profile_json, '$.report.profile') = 'partial'
    OR (json_extract(site_profile_json, '$.report.personStep') IS NOT NULL
      AND NOT coalesce(json_extract(site_profile_json, '$.reviewedAt')
        >= json_extract(site_profile_json, '$.reportedAt'), 0)))))))`;

export const UNCHECKED_ENABLED = `(enabled = 1 AND instruction_status <> 'validated')`;

export const COLUMNS = `s.id, s.label, s.url, s.enabled, s.provider, s.lane, s.health,
 s.last_searched_at AS lastSearchedAt, s.sign_in_state AS signInState,
 s.custom_instructions AS customInstructions, s.instruction_status AS instructionStatus,
 s.validated_instruction_id AS validatedInstructionId, s.draft_instruction_id AS draftInstructionId,
 s.last_debug_run_id AS lastDebugRunId, s.last_verified_at AS lastVerifiedAt, s.stale_reason AS staleReason,
 s.added_by AS addedBy, s.batch_id AS batchId, s.added_reason AS addedReason,
 s.added_request_summary AS addedRequestSummary, s.site_profile_json AS siteProfileJson`;

export type SiteRow = Omit<JobSite, "enabled" | "siteProfile"> & {
  enabled: number;
  siteProfileJson: string | null;
};

export const toSite = ({ siteProfileJson, ...row }: SiteRow): JobSite => ({
  ...row,
  enabled: Boolean(row.enabled),
  ...(siteProfileJson
    ? {
        siteProfile: JobSiteProfileStateSchema.parse(
          JSON.parse(siteProfileJson),
        ),
      }
    : {}),
});
