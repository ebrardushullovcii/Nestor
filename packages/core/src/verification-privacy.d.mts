export function withVerificationPrivacy<T>(work: () => Promise<T>): Promise<T>;
export function markVerificationPrivate(): void;
export function verificationIsPrivate(): boolean;
export function omitAuxiliaryVerificationTrace(): void;
export function auxiliaryVerificationTraceIsOmitted(): boolean;
export function holdVerificationTrace(
  write: (codeSeen: boolean) => void,
): boolean;
export function rememberVerificationSecret(value: string, ref?: string): void;
export function isVerificationBoxWrite(ref: unknown, value: unknown): boolean;
export function redactVerificationText(text: string): string;
export function redactVerificationData<T>(value: T): T;
