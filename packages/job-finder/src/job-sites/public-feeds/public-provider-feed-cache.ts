import type { DiscoveryFeedResult } from "@nestor/contracts";
import { rememberPreparedDiscoveryPosting } from "./discovery-feed-executor";
import {
  rememberPreparedListingContent,
  rememberPreparedJobIdentity,
} from "../../matching/job-identity";
import { rememberPreparedBodySalaryRange } from "../../matching/discovery-posting-preparation";
import { rememberDiscoveryListingFingerprints } from "../../matching/workspace-discovery-ledger";

export function rememberFeedPreparations(
  parsedPublicApiRecords: DiscoveryFeedResult,
) {
  const { jobs, preparations } = parsedPublicApiRecords;
  for (const [position, preparation] of preparations.entries()) {
    const raw = jobs[position]!;
    const job = { ...raw, ...preparation.normalized };
    rememberPreparedDiscoveryPosting(raw, job);
    rememberPreparedListingContent(job, preparation.content);
    rememberPreparedListingContent(raw, preparation.screeningContent);
    rememberPreparedJobIdentity(job, preparation.keys);
    rememberPreparedJobIdentity(raw, preparation.screeningKeys);
    rememberPreparedBodySalaryRange(job, preparation.bodySalaryRange);
    rememberPreparedBodySalaryRange(raw, preparation.screeningBodySalaryRange);
    rememberDiscoveryListingFingerprints(
      job,
      preparation.fingerprints,
      preparation.matchAssessmentPostingFingerprint,
    );
    rememberDiscoveryListingFingerprints(
      raw,
      preparation.screeningFingerprints,
      preparation.screeningMatchAssessmentPostingFingerprint,
    );
  }
  return jobs;
}
