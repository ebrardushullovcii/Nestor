export function withVerificationPrivacy<T>(work: () => Promise<T>): Promise<T>;
export function markVerificationPrivate(): void;
export function verificationIsPrivate(): boolean;
export function setVerificationPagePrivate(isPrivate: boolean): void;
export function setAuxiliaryVerificationTraceOmitted(omitted: boolean): void;
export function auxiliaryVerificationTraceIsOmitted(): boolean;
export function verificationHistoryIsPrivate(): boolean;
export function rememberPrivateMailboxText(text: string): void;
export function snapshotObservedMailboxTexts(): string[];
export function redactObservedMailboxText(text: string): string;
export function wasObservedInPrivateMailbox(value: string): boolean;
export function hasRememberedVerificationSecrets(): boolean;
export function isVerificationMailboxUrl(url: unknown): boolean;
export function holdVerificationTrace(
  write: (codeSeen: boolean) => void,
): boolean;
export function rememberVerificationSecret(value: string, ref?: string): void;
export function isVerificationBoxWrite(ref: unknown, value: unknown): boolean;
export function redactVerificationText(text: string): string;
export function rememberTraceValue(value: string): void;
export function redactRememberedTraceValues(text: string): string;
export function verificationTextRedactor():
  | ((text: string) => string)
  | undefined;
export interface MailboxTextRedactor {
  hasHistory: () => boolean;
  redact: (text: string) => string;
}
export function mailboxTextRedactor(): MailboxTextRedactor | undefined;
export function redactVerificationData<T>(value: T): T;
export interface DurableMailboxEvidenceOptions {
  observedMailboxTexts?: readonly string[];
}
export function sanitizeDurableMailboxEvidence(
  text: string,
  options?: DurableMailboxEvidenceOptions,
): string;
