import { createHash, randomUUID } from "node:crypto";
import type { IpcMainEvent } from "electron";
import {
  BrowserPasswordCaptureSchema,
  type BrowserPasswordPrompt,
} from "@nestor/contracts";
import { passwordOrigin, passwordOriginsMatch } from "../password-origin";
import type { PasswordsState} from "./passwords-state";
import { openVault, pageOf } from "./passwords-state";

/** Recognises a login without keeping its password. */
function loginDigest(login: {
  origin: string;
  username: string;
  password: string;
}): string {
  const { origin, username, password } = login;
  return createHash("sha256")
    .update(JSON.stringify({ origin, username, password }))
    .digest("hex");
}

export async function captureLater(
  passwords: PasswordsState,
  event: Pick<IpcMainEvent, "sender" | "senderFrame">,
  input: unknown,
): Promise<void> {
  await Promise.resolve(captureNow(passwords, event, input));
}

export function captureNow(
  passwords: PasswordsState,
  event: Pick<IpcMainEvent, "sender" | "senderFrame">,
  input: unknown,
): void {
  // Do not throw a Zod error containing the rejected secret-bearing input.
  const parsed = BrowserPasswordCaptureSchema.safeParse(input);
  const frame = event.senderFrame;
  const page = passwords.host
    .pages()
    .find((page) => page.contents === event.sender);
  if (
    !parsed.success ||
    !frame ||
    !page ||
    !page.contents.mainFrame.framesInSubtree.includes(frame)
  )
    return;
  const value = parsed.data;
  if (
    !passwordOriginsMatch(
      page.contents.getURL(),
      frame.url,
      value.action,
      value.origin,
    ) ||
    !openVault(passwords).available() ||
    openVault(passwords).hasDraftPassword(value.origin, value.password)
  )
    return;
  const digest = loginDigest(value);
  if (passwords.dismissed.get(page.id)?.digest === digest) return;
  const existing = openVault(passwords)
    .list(value.origin)
    .find((row) => row.username === value.username);
  if (existing) {
    try {
      if (openVault(passwords).read(existing.id)?.password === value.password)
        return;
    } catch {
      /* The person can replace an unreadable saved entry. */
    }
  }
  const old = passwords.pending.get(page.id);
  if (
    old &&
    old.metadata.origin === value.origin &&
    old.metadata.username === value.username &&
    old.password === value.password
  )
    return;
  passwords.pending.set(page.id, {
    metadata: {
      id: randomUUID(),
      tabId: page.id,
      origin: value.origin,
      username: value.username,
      update: !!existing,
    },
    password: value.password,
    expires: Date.now() + 120000,
  });
  passwords.host.changed();
}

export function pendingPrompt(
  passwords: PasswordsState,
  tabId: string | null,
): BrowserPasswordPrompt | null {
  const pending = tabId ? passwords.pending.get(tabId) : null;
  if (!pending || pending.expires < Date.now()) return null;
  const page = pageOf(passwords, tabId!);
  if (
    !page ||
    passwordOrigin(page.contents.getURL()) !== pending.metadata.origin
  )
    return null;
  return pending.metadata;
}

export function forgetTab(passwords: PasswordsState, tabId: string): void {
  passwords.draftOrigins.delete(tabId);
  clearCapture(passwords, tabId);
}

export function clearCapture(passwords: PasswordsState, tabId: string): void {
  passwords.pending.delete(tabId);
  passwords.dismissed.delete(tabId);
  for (const fill of passwords.fills.values())
    if (fill.tabId === tabId) fill.resolve(false);
}

export function pageNavigated(
  passwords: PasswordsState,
  tabId: string,
  url: string,
): void {
  const pending = passwords.pending.get(tabId);
  if (pending && pending.metadata.origin !== passwordOrigin(url))
    clearCapture(passwords, tabId);
}

export function savePending(passwords: PasswordsState, promptId: string): void {
  const entry = [...passwords.pending.entries()].find(
    ([, value]) => value.metadata.id === promptId,
  );
  if (!entry || !pendingPrompt(passwords, entry[0]))
    throw new Error(
      "This save offer expired. Enter the login on the site again.",
    );
  const [tabId, value] = entry;
  openVault(passwords).save({
    origin: value.metadata.origin,
    username: value.metadata.username,
    password: value.password,
  });
  clearCapture(passwords, tabId);
  passwords.host.changed();
}

export function dismissPending(
  passwords: PasswordsState,
  promptId: string,
): void {
  for (const [tabId, value] of passwords.pending)
    if (value.metadata.id === promptId) {
      // Suppress repeat offers for this login, without retaining the password.
      const digest = loginDigest({
        ...value.metadata,
        password: value.password,
      });
      passwords.dismissed.set(tabId, { digest, expires: Date.now() + 120000 });
      passwords.pending.delete(tabId);
    }
  passwords.host.changed();
}

export function clearPasswords(passwords: PasswordsState): void {
  for (const page of passwords.host.pages()) forgetTab(passwords, page.id);
  passwords.pending.clear();
  passwords.dismissed.clear();
  openVault(passwords).clear();
  passwords.host.changed();
}

/** Offers and dismissals that nobody answered go away by themselves. */
export function expireOffers(passwords: PasswordsState): void {
  const timer = setInterval(() => {
    let changed = false;
    for (const [id, value] of passwords.pending)
      if (value.expires < Date.now()) {
        passwords.pending.delete(id);
        changed = true;
      }
    for (const [id, value] of passwords.dismissed)
      if (value.expires < Date.now()) passwords.dismissed.delete(id);
    if (changed) passwords.host.changed();
  }, 5000);
  timer.unref();
}
