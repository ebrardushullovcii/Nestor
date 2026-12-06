import type { CandidateProfile } from "@nestor/contracts";

type SendDecisionOutcome = "submitted" | "failed" | "uncertain" | "waiting";

const SEND_OUTCOME_PRECEDENCE: readonly SendDecisionOutcome[] = [
  "submitted",
  "uncertain",
  "waiting",
  "failed",
];

/**
 * Aggregate multiple send decisions in one attempt using strict safety precedence:
 * submitted > uncertain > waiting > failed.
 *
 * Never uses last-write-wins, so a subsequent failed press cannot mask an
 * earlier uncertain or waiting send.
 */
export function aggregateSendOutcome(
  decisions: Iterable<SendDecisionOutcome>,
): SendDecisionOutcome | null {
  const seen = new Set<SendDecisionOutcome>();
  for (const decision of decisions) {
    seen.add(decision);
  }
  for (const outcome of SEND_OUTCOME_PRECEDENCE) {
    if (seen.has(outcome)) return outcome;
  }
  return null;
}

/**
 * Decide whether the send-ledger update should be appended to a tool result.
 * Under append-only history, unsettled send facts repeat on every fresh
 * observation of the application form while any send remains unsettled, while
 * non-form tools only emit when the ledger string changes.
 */
export function selectSendLedgerUpdate(input: {
  appendOnlyHistory: boolean;
  unresolvedFact: string;
  latestSend: string;
  lastSendFact: string;
  observedForm: boolean;
}): string {
  if (!input.appendOnlyHistory) return input.unresolvedFact;
  if (
    input.latestSend !== input.lastSendFact ||
    (Boolean(input.unresolvedFact) && input.observedForm)
  ) {
    return input.latestSend;
  }
  return "";
}

interface CanonicalProfileIdentity {
  exactTexts: ReadonlySet<string>;
  phoneDigits: ReadonlySet<string>;
}

const PHONE_LIKE_PATTERN = /^[\d\p{Zs}\t+().-]+$/u;

function normalizeIdentityText(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

/**
 * Collect canonical Profile identity values (name, email, phone) so they are
 * never falsely stripped from application review cards by mailbox heuristics
 * after a Gmail visit. Real verification secrets remain governed by
 * redactVerificationText.
 */
export function buildCanonicalProfileIdentity(
  profile: Pick<
    CandidateProfile,
    | "firstName"
    | "middleName"
    | "lastName"
    | "fullName"
    | "preferredDisplayName"
    | "email"
    | "secondaryEmail"
    | "phone"
    | "backupPhone"
    | "applicationIdentity"
  >,
): CanonicalProfileIdentity {
  const exactTexts = new Set<string>();
  const phoneDigits = new Set<string>();

  const addText = (raw: string | null | undefined) => {
    if (typeof raw !== "string") return;
    const normalized = normalizeIdentityText(raw);
    if (normalized) exactTexts.add(normalized);
  };
  const addPhone = (raw: string | null | undefined) => {
    if (typeof raw !== "string") return;
    addText(raw);
    const digits = raw.replace(/\D/gu, "");
    // Require >= 7 digits so 4-6 digit OTP codes can never match a phone entry.
    if (digits.length >= 7) phoneDigits.add(digits);
  };

  addText(profile.fullName);
  addText(profile.firstName);
  addText(profile.middleName);
  addText(profile.lastName);
  addText(profile.preferredDisplayName);
  if (profile.firstName && profile.lastName) {
    addText(`${profile.firstName} ${profile.lastName}`);
  }
  if (profile.firstName && profile.middleName && profile.lastName) {
    addText(`${profile.firstName} ${profile.middleName} ${profile.lastName}`);
  }
  addText(profile.email);
  addText(profile.secondaryEmail);
  addText(profile.applicationIdentity.preferredEmail);
  addPhone(profile.phone);
  addPhone(profile.backupPhone);
  addPhone(profile.applicationIdentity.preferredPhone);

  return { exactTexts, phoneDigits };
}

/** Exact match against canonical applicant Profile identity values only. */
export function isCanonicalProfileIdentityValue(
  value: string,
  identity: CanonicalProfileIdentity,
): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (identity.exactTexts.has(normalizeIdentityText(trimmed))) return true;
  if (PHONE_LIKE_PATTERN.test(trimmed)) {
    const digits = trimmed.replace(/\D/gu, "");
    if (digits.length >= 7 && identity.phoneDigits.has(digits)) return true;
  }
  return false;
}
