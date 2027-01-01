import type { SourceDebugWorkerAttempt } from "@nestor/contracts";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import { normalizeInstructionLine } from "./source-instruction-filtering";

// Older attempts copied the browser runtime's warning into confirmed facts.
export function isRuntimeStopNotice(line: string): boolean {
  return line.startsWith("Stopped early after reading ");
}

export function isSourceDebugRunDiagnostic(
  line: string,
  attempt: SourceDebugWorkerAttempt,
): boolean {
  const normalized = normalizeInstructionLine(
    line.replace(/^detail note:\s*/iu, ""),
  );
  const diagnostics = [attempt.blockerSummary];
  if (
    attempt.completionMode !== "structured_finish" &&
    attempt.completionMode !== "forced_finish"
  ) {
    diagnostics.push(attempt.completionReason);
  }
  return (
    isRuntimeStopNotice(normalized) ||
    diagnostics.some(
      (diagnostic) =>
        diagnostic !== null &&
        normalizeInstructionLine(diagnostic) === normalized,
    )
  );
}

/** What the check itself reported, as it reported it. */
export function collectAttemptInstructionGuidance(
  attempt: SourceDebugWorkerAttempt | undefined,
): string[] {
  if (!attempt) return [];
  return uniqueStrings(
    [attempt.resultSummary, ...attempt.confirmedFacts]
      .map((line) => line.trim())
      .filter((line) => line && !isSourceDebugRunDiagnostic(line, attempt)),
  );
}
