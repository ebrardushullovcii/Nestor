import type { WebContents, WebFrameMain } from "electron";
import type { BrowserPasswordPrompt } from "@nestor/contracts";
import type { PasswordVault } from "../password-vault";

export interface PasswordPage {
  id: string;
  contents: WebContents;
}

export interface PasswordHost {
  pages(): readonly PasswordPage[];
  changed(): void;
  chooseAccount?(tabId: string): void;
}

interface PendingPassword {
  metadata: BrowserPasswordPrompt;
  password: string;
  expires: number;
}

/** Everything BrowserPasswords remembers while the app runs. */
export class PasswordsState {
  vaultInstance: PasswordVault | null = null;
  // Remember which origin offered a draft if signup redirects this tab.
  readonly draftOrigins = new Map<string, Map<string, string>>();
  readonly pending = new Map<string, PendingPassword>();
  readonly fills = new Map<
    string,
    { tabId: string; frame: WebFrameMain; resolve(ok: boolean): void }
  >();
  readonly dismissed = new Map<string, { digest: string; expires: number }>();
  constructor(
    readonly host: PasswordHost,
    readonly vaultFactory: () => PasswordVault,
    readonly profileSignInEmail: () => string | null,
  ) {}
}

export function openVault(passwords: PasswordsState): PasswordVault {
  return (passwords.vaultInstance ??= passwords.vaultFactory());
}

export function pageOf(passwords: PasswordsState, tabId: string) {
  return passwords.host
    .pages()
    .find((page) => page.id === tabId && !page.contents.isDestroyed());
}
