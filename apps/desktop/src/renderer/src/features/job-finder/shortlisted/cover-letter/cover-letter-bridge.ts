export type LetterBridge = Pick<
  Window["nestor"]["jobFinder"],
  "getJobCoverLetter" | "saveJobCoverLetter" | "draftJobCoverLetter"
>;

/** The calls this section needs, when the bridge has them. */
export function letterBridge(): LetterBridge | null {
  // Partial: screens and tests may expose only some of the bridge.
  const bridge: Partial<LetterBridge> | undefined = window.nestor?.jobFinder;
  return typeof bridge?.getJobCoverLetter === "function" &&
    typeof bridge.saveJobCoverLetter === "function" &&
    typeof bridge.draftJobCoverLetter === "function"
    ? (bridge as LetterBridge)
    : null;
}

/** Whether this build's bridge can read, write and save a job's letter. */
export function coverLetterAvailable(): boolean {
  return letterBridge() !== null;
}
