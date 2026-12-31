import { type JobSearchStatus } from "@nestor/contracts";

export interface SearchStatusProps {
  status: JobSearchStatus;
  error: string | null;
  noSites: boolean;
  onDismissError?: (() => void) | undefined;
  onRescoreMissingStale?: (() => void) | undefined;
  onStopScoring?: (() => void) | undefined;
}
