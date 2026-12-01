import type {
  SourceDebugWorkerAttempt,
} from "@nestor/contracts";
import { uniqueStrings } from "./shared";

/** What the check itself reported, as it reported it. */
export function collectAttemptInstructionGuidance(
  attempt: SourceDebugWorkerAttempt | undefined,
): string[] {
  return uniqueStrings(
    [attempt?.resultSummary ?? "", ...(attempt?.confirmedFacts ?? [])]
      .map((line) => line.trim())
      .filter(Boolean),
  );
}

