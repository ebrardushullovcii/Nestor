import type { ResumeLevel } from "@nestor/contracts";

export type SentRow = {
  id: number;
  job_id: number;
  attempt: number;
  submitted_at: number;
  submission_outcome_id: string | null;
  submission_outcome_json: string | null;
  company: string;
  title: string;
  url: string;
  posted_at: number;
  source_label: string;
  fit_json: string | null;
};

/** The few receipt fields a record reads; older receipts need not parse whole. */
export interface Receipt {
  id: string | null;
  outcome: string | null;
  resultId: string | null;
  idempotencyKey: string | null;
  preflightId: string | null;
  applicationRecordId: string | null;
  /** Each evidence entry's page origin, oldest first. */
  origins: string[];
  confirmedByPerson: boolean;
}

export interface Press {
  origin: string | null;
  sha256: string | null;
}

/**
 * What writing records reads from the send ledger. One reader serves a whole
 * pass, so a pass over many applications reads a table it needs whole once
 * instead of once per application.
 */
export interface LedgerRead {
  /**
   * Whether the ledger holds the send a receipt names: that receipt itself,
   * or a send call under its key that went out or may have.
   */
  holds(receipt: Receipt): boolean;
  /** Every press the ledger holds for an application, whatever came of it. */
  presses(applicationId: number): Press[];
  /** The one confirmed press the ledger holds for an application, if exactly one. */
  confirmation(row: SentRow): Receipt | null;
}

export interface Artifact {
  attempt: number;
  sha256: string | null;
  fileName: string | null;
  docxSha256: string | null;
  docxFileName: string | null;
  level: string | null;
  source: string | null;
}

export interface StoredFit {
  raw: Record<string, unknown>;
  score: number;
  short: string | null;
  summary: string | null;
  scoredAt: number;
  scorerVersion: number | null;
}

export interface ResumeFact {
  level: ResumeLevel | null;
  fileName: string | null;
  sha256: string;
  basis: "send_ledger" | "prepared";
}

export const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

export const digest = (value: unknown): string | null => {
  const hex = text(value)?.toLowerCase();
  return hex && /^[a-f0-9]{64}$/u.test(hex) ? hex : null;
};

export function parseObject(
  raw: string | null,
): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function readReceipt(raw: string | null): Receipt | null {
  const value = parseObject(raw);
  if (!value) return null;
  const evidence = Array.isArray(value.evidence)
    ? (value.evidence as unknown[]).filter(
        (entry): entry is Record<string, unknown> =>
          Boolean(entry) && typeof entry === "object",
      )
    : [];
  return {
    id: text(value.id),
    outcome: text(value.outcome),
    resultId: text(value.resultId),
    idempotencyKey: text(value.idempotencyKey),
    preflightId: text(value.preflightId),
    applicationRecordId: text(value.applicationRecordId),
    origins: evidence.flatMap((entry) => {
      const destination = entry.destination as
        | Record<string, unknown>
        | undefined;
      const origin = text(destination?.origin);
      return origin ? [origin] : [];
    }),
    confirmedByPerson: evidence.some(
      (entry) => entry.kind === "operator_confirmation",
    ),
  };
}
