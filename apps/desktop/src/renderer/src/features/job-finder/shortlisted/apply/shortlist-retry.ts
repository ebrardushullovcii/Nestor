import { type ShortlistedRow } from "@nestor/contracts";
import { applyFailed } from "../../shared/resume/resume-format";

export type RetryGroup = "failures" | "postings";

export type RecheckScope = "all" | "unverified" | "settled";

export function isUnverifiedPostingRetry(row: ShortlistedRow): boolean {
  return (
    row.resume?.state === "failed" &&
    Boolean(row.resume.recoverableRead) &&
    !(row.application && !applyFailed(row.application))
  );
}

export function isSettledPostingRetry(row: ShortlistedRow): boolean {
  return (
    row.resume?.state === "failed" &&
    Boolean(row.resume.postingResult) &&
    !row.resume.recoverableRead
  );
}

export function retryGroup(row: ShortlistedRow): RetryGroup | null {
  if (row.resume?.state !== "failed") return null;
  if (
    row.resume.recoverableRead &&
    row.application &&
    !applyFailed(row.application)
  )
    return null;
  return row.resume.postingResult || row.resume.recoverableRead
    ? "postings"
    : "failures";
}
