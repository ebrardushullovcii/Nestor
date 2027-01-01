// ADR 0079: ordinary site requests and service workers run normally. Legacy
// hooks remain for session compatibility; none installs a request fence.

import type { Page, Locator, Request } from "playwright";
import type {
  ApplyBlockedAttempt,
  ApplyRequestPermit,
  ApplyUploadFile,
} from "@nestor/contracts";

export function getPrepareOnlyRequestPermit(
  request: Request,
): ApplyRequestPermit | null {
  void request;
  return null;
}

export function allowPrepareOnlyRunNavigation(page: Page, url: string): void {
  void page;
  void url;
}

interface PrepareOnlyGuardSnapshot {
  installed: boolean;
  blockedAttempts: ApplyBlockedAttempt[];
}

export function readPrepareOnlyIntermediateWriteCount(page: Page): number {
  void page;
  return 0;
}

export function drainPrepareOnlyIntermediateWrites(page: Page): Promise<void> {
  void page;
  return Promise.resolve();
}

export function openPrepareOnlyAuthorizedFormActionWindow(
  page: Page,
  locator: Locator,
  durationMs: number | null = 20_000,
  expected?: { action: string; method: "POST" },
): Promise<void> {
  void page;
  void locator;
  void durationMs;
  void expected;
  return Promise.resolve();
}

export function waitForPrepareOnlyAuthorizedFormAction(
  page: Page,
  timeoutMs = 3_000,
): Promise<void> {
  void page;
  void timeoutMs;
  return Promise.resolve();
}

export function closePrepareOnlyAuthorizedFormActionWindow(
  page: Page,
): Promise<void> {
  void page;
  return Promise.resolve();
}

export function openPrepareOnlyFinalActionWindow(
  page: Page,
  durationMs = 20_000,
): Promise<void> {
  void page;
  void durationMs;
  return Promise.resolve();
}

export function closePrepareOnlyFinalActionWindow(page: Page): Promise<void> {
  void page;
  return Promise.resolve();
}

export function ensurePrepareOnlyMutationGuard(
  page: Page,
  intermediateMutationsAuthorized: boolean,
  intermediateMutationAllowedOrigins: readonly string[] = [],
  attachmentUploadsAuthorized = false,
): Promise<PrepareOnlyGuardSnapshot> {
  void page;
  void intermediateMutationsAuthorized;
  void intermediateMutationAllowedOrigins;
  void attachmentUploadsAuthorized;
  return Promise.resolve({ installed: false, blockedAttempts: [] });
}

export function openPrepareOnlyIntermediateMutationWindow(
  page: Page,
): Promise<void> {
  void page;
  return Promise.resolve();
}

export function closePrepareOnlyIntermediateMutationWindow(
  page: Page,
): Promise<void> {
  void page;
  return Promise.resolve();
}

export function openPrepareOnlyAttachmentUploadWindow(
  page: Page,
  file: ApplyUploadFile,
  field: string | null = null,
): Promise<void> {
  void page;
  void file;
  void field;
  return Promise.resolve();
}

export function closePrepareOnlyAttachmentUploadWindow(
  page: Page,
): Promise<void> {
  void page;
  return Promise.resolve();
}

export function registerPrepareOnlyPreparedValue(
  page: Page,
  value: string,
): Promise<void> {
  void page;
  void value;
  return Promise.resolve();
}

export function markPrepareOnlyPickerChoice(
  page: Page,
  values: readonly string[],
): Promise<void> {
  void page;
  void values;
  return Promise.resolve();
}

export function getBlockedPrepareOnlyAttempts(
  page: Page,
): Promise<ApplyBlockedAttempt[]> {
  void page;
  return Promise.resolve([]);
}

export const hasPrepareOnlyPreparedValues = (page: Page): boolean => {
  void page;
  return false;
};
