import type { JobStore } from "../../shared/store";
import type { loadCumulativeProgressUsage } from "../submissions/submission-usage";

export type ConfirmedDetailSql = JobStore["sql"];
export type ConfirmedProgress = ReturnType<typeof loadCumulativeProgressUsage>;
export interface ExistingApplicationDetails {
  attempt: number;
  resume_artifact_json: string;
  execution_json: string | null;
  review_json: string | null;
  authority_envelope_id: string | null;
  profile_digest: string;
}
export interface ConfirmedApplicationJob {
  company: string;
  url: string;
  apply_url: string | null;
}
