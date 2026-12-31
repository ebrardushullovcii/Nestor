import type { Page } from "playwright";
import {
  isVerificationMailboxUrl,
  mailboxTextRedactor,
  verificationTextRedactor,
  type MailboxTextRedactor,
} from "@nestor/core/run-trace";

const privatePages = new WeakSet<Page>();

const verificationPages = new WeakSet<Page>();

export const activeSecretWrites = new WeakMap<Page, number>();

export const verificationRedactors = new WeakMap<
  Page,
  Set<(text: string) => string>
>();

export const mailboxRedactors = new WeakMap<Page, Set<MailboxTextRedactor>>();

export const SECRET_WRITE_ACTIONS = new Set([
  "fillText",
  "typeKeys",
  "pressKey",
  "type",
  "fill_fields",
]);

export function attachCurrentVerificationRedactor(page: Page): void {
  const redact = verificationTextRedactor();
  if (!redact) return;
  const redactors = verificationRedactors.get(page) ?? new Set();
  redactors.add(redact);
  verificationRedactors.set(page, redactors);
}

export function attachCurrentMailboxRedactor(page: Page): void {
  const redactor = mailboxTextRedactor();
  if (!redactor) return;
  const redactors = mailboxRedactors.get(page) ?? new Set();
  redactors.add(redactor);
  mailboxRedactors.set(page, redactors);
}

/** Private pages (such as mailbox tabs) have no retained text or pixels. */
export function markPrivateTracePage(page: Page): void {
  privatePages.add(page);
}

export function setVerificationTracePage(page: Page, active: boolean): void {
  if (active) {
    verificationPages.add(page);
    attachCurrentVerificationRedactor(page);
    attachCurrentMailboxRedactor(page);
  } else verificationPages.delete(page);
}

/** Whether stored copies of this tab must be skipped now (tab-scoped). */
export const pageTraceIsPrivate = (page: Page): boolean =>
  privatePages.has(page) ||
  verificationPages.has(page) ||
  isVerificationMailboxUrl(page.url());
