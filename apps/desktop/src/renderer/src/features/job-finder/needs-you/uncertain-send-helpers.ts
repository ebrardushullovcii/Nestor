import type { ApplicationDetails, ApplicationRow } from "@nestor/contracts";

/** Only current, unresolved receipts count. Send history also contains superseded checks. */
export function latestReceiptCheckAt(
  details: ApplicationDetails | null,
): string | undefined {
  if (!details) return undefined;
  const now = Date.now();
  let latest = -Infinity;
  let observedAt: string | undefined;
  for (const receipt of [
    details.receipt,
    ...(details.otherSendReceipts ?? []),
  ]) {
    if (receipt?.outcome !== "outcome_uncertain") continue;
    for (const entry of receipt.evidence) {
      if (!entry.receiptCheck) continue;
      const time = Date.parse(entry.observedAt);
      if (time > latest && time <= now) {
        latest = time;
        observedAt = entry.observedAt;
      }
    }
  }
  return observedAt;
}

/** Formats a receipt-check ISO timestamp into a short readable date (e.g. "Dec 19"). */
function formatReceiptCheckedDay(iso?: string): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms > Date.now()) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(new Date(ms));
}

/** True when AI already ran a receipt check on this uncertain row without being interrupted. */
export function isUncertainRowAiChecked(
  row: ApplicationRow,
  checkedUncertainIds: ReadonlySet<number>,
  findings: Readonly<Record<number, string>>,
): boolean {
  return (
    checkedUncertainIds.has(row.id) ||
    Boolean(findings[row.id]) ||
    Boolean(row.receiptCheck && !row.receiptCheckInterruption)
  );
}

/** Concise inline status line for an already-checked uncertain send. */
export function formatUncertainCheckedCue(iso?: string): string {
  const day = formatReceiptCheckedDay(iso);
  return day ? `Checked ${day} · still unclear` : "Checked · still unclear";
}

/** Summary parts for the batch AI receipt-check toast. */
export function summarizeBatchReceiptCheck(counts: {
  confirmedSent: number;
  confirmedNotSent: number;
  stillUncertain: number;
  failed: number;
}): string[] {
  return [
    counts.confirmedSent > 0 ? `${counts.confirmedSent} sent` : null,
    counts.confirmedNotSent > 0 ? `${counts.confirmedNotSent} not sent` : null,
    counts.stillUncertain > 0
      ? `${counts.stillUncertain} still uncertain`
      : null,
    counts.failed > 0 ? `${counts.failed} couldn’t be checked` : null,
  ].filter((part): part is string => part !== null);
}
