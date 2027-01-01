import type { ApplyBlockedAttempt } from "@nestor/contracts";
import type { Page } from "playwright";
import { getBlockedPrepareOnlyAttempts } from "../../prepare-only/playwright-application-flow";

const attemptWeight = (attempt: ApplyBlockedAttempt): number =>
  attempt.kind.includes("submit")
    ? 3
    : attempt.kind === "download"
      ? 2
      : attempt.kind === "popup_open" || attempt.kind === "window_open"
        ? 1
        : 0;

/** Hands out each blocked attempt once, the most telling first. */
export function createBlockedAttemptReader(
  page: Page,
): () => Promise<ApplyBlockedAttempt | null> {
  // Attempts already handed to the workflow layer. Each read hands out one
  // it has not seen, and the one that matters most first: the page trying to
  // open a tab or send the form is never hidden behind its own analytics.
  const handedOut = new Set<string>();
  return async (): Promise<ApplyBlockedAttempt | null> => {
    const unseen = (await getBlockedPrepareOnlyAttempts(page)).filter(
      (attempt) =>
        !handedOut.has(
          `${attempt.kind}|${attempt.method}|${attempt.url ?? ""}|${attempt.at}`,
        ),
    );
    if (unseen.length === 0) {
      return null;
    }
    const chosen = unseen.reduce((best, attempt) =>
      attemptWeight(attempt) > attemptWeight(best) ? attempt : best,
    );
    handedOut.add(
      `${chosen.kind}|${chosen.method}|${chosen.url ?? ""}|${chosen.at}`,
    );
    return chosen;
  };
}
