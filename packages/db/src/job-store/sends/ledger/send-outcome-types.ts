export function parse(value: string | null): unknown {
  try {
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

export interface EffectiveLedgerOutcome {
  id: string;
  jobId: string;
  outcome: string;
  value: string;
  /**
   * Canonical confirmed-send timestamp (epoch ms) for effective `submitted`
   * outcomes, preserving the original confirmation or attempt timestamp when a
   * later revision re-confirms an older receipt.
   */
  confirmedAtMs?: number | null;
}
