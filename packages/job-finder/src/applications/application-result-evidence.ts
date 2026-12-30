import type { ApplyExecutionResult } from "@nestor/contracts";
import {
  sanitizeDurableMailboxEvidence,
  sanitizeReopenUrl,
} from "@nestor/core/run-trace";

export function sanitizeApplicationResult(state: {
  captureMailboxProvenance: () => void;
  durableEvidenceOptions: () => Parameters<
    typeof sanitizeDurableMailboxEvidence
  >[1];
  result: ApplyExecutionResult;
  accessHandoff: boolean | undefined;
}) {
  const {
    captureMailboxProvenance,
    durableEvidenceOptions,
    result,
    accessHandoff,
  } = state;

  captureMailboxProvenance();
  const evidenceOptions = durableEvidenceOptions();
  const sanitizedAlreadyApplied = result.alreadyApplied
    ? {
        ...result.alreadyApplied,
        evidence: sanitizeDurableMailboxEvidence(
          result.alreadyApplied.evidence,
          evidenceOptions,
        ),
      }
    : undefined;
  const sanitizedSkipReason =
    result.skipReason !== undefined && result.skipReason !== null
      ? sanitizeDurableMailboxEvidence(result.skipReason, evidenceOptions)
      : result.skipReason;
  const sanitizedDetail =
    typeof result.detail === "string"
      ? sanitizeDurableMailboxEvidence(result.detail, evidenceOptions)
      : result.detail;
  const sanitizedSummary =
    typeof result.summary === "string"
      ? sanitizeDurableMailboxEvidence(result.summary, evidenceOptions)
      : result.summary;
  const sanitizedBlocker = result.blocker
    ? {
        ...result.blocker,
        ...(accessHandoff
          ? { url: sanitizeReopenUrl(result.blocker.url) }
          : {}),
        summary: sanitizeDurableMailboxEvidence(
          result.blocker.summary,
          evidenceOptions,
        ),
        detail:
          typeof result.blocker.detail === "string"
            ? sanitizeDurableMailboxEvidence(
                result.blocker.detail,
                evidenceOptions,
              )
            : result.blocker.detail,
      }
    : result.blocker;
  const sanitizedResult = {
    ...result,
    ...(accessHandoff
      ? {
          replay: {
            ...result.replay,
            lastUrl: sanitizeReopenUrl(result.replay.lastUrl),
          },
        }
      : {}),
    ...(sanitizedAlreadyApplied !== undefined
      ? { alreadyApplied: sanitizedAlreadyApplied }
      : {}),
    ...(sanitizedSkipReason !== undefined
      ? { skipReason: sanitizedSkipReason }
      : {}),
    ...(sanitizedDetail !== undefined ? { detail: sanitizedDetail } : {}),
    ...(sanitizedSummary !== undefined ? { summary: sanitizedSummary } : {}),
    ...(sanitizedBlocker !== undefined ? { blocker: sanitizedBlocker } : {}),
  };
  return { evidenceOptions, sanitizedResult };
}
