import type { Page } from "playwright";

export const auxiliaryClosers = new WeakMap<
  Page,
  (keepSendTab: boolean) => Promise<void>
>();

export const activePages = new WeakMap<Page, () => Page>();

const sendPages = new WeakMap<Page, Page>();

export const activeProbePages = new WeakSet<Page>();

/** The task tab the model works in now; the form tab itself otherwise. */
export function activeTaskPage(primary: Page): Page {
  const page = activePages.get(primary)?.();
  return page && !page.isClosed() ? page : primary;
}

/** An auxiliary tab that carried an application send stays for final evidence. */
export function rememberTaskSendPage(primary: Page, page: Page): void {
  if (page !== primary) sendPages.set(primary, page);
}

export function taskSendPage(primary: Page): Page | null {
  const page = sendPages.get(primary);
  return page && !page.isClosed() ? page : null;
}

/** Closes any open auxiliary task tabs bound to `primary` (e.g. mailbox OTP tabs). */
export async function closeTaskAuxiliaryTabs(
  primary: Page,
  options?: { keepSendTab?: boolean },
): Promise<void> {
  await auxiliaryClosers.get(primary)?.(options?.keepSendTab ?? true);
}

export const owners = new WeakMap<Page, (page: Page) => void | Promise<void>>();

export function configureTaskPageOwner(
  page: Page,
  owner: ((page: Page) => void | Promise<void>) | undefined,
): void {
  if (owner) owners.set(page, owner);
}

export function inheritTaskPageOwner(primary: Page, child: Page): void {
  configureTaskPageOwner(child, owners.get(primary));
}
