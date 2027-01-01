import { snapshotObservedMailboxTexts } from "@nestor/core/run-trace";

export function trackApplicationMailboxEvidence() {
  const observedMailboxTexts = new Set<string>();
  const captureMailboxProvenance = () => {
    for (const chunk of snapshotObservedMailboxTexts()) {
      observedMailboxTexts.add(chunk);
    }
  };
  const durableEvidenceOptions = () =>
    observedMailboxTexts.size > 0
      ? { observedMailboxTexts: [...observedMailboxTexts] }
      : undefined;
  return { captureMailboxProvenance, durableEvidenceOptions };
}
