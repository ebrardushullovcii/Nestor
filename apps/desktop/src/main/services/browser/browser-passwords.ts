import { app, safeStorage, type IpcMain, type IpcMainEvent } from "electron";
import path from "node:path";
import {
  BrowserPasswordFilledSchema,
  type BrowserPasswordPrompt,
  type BrowserPasswordFieldTarget,
  type BrowserPasswordsList,
  type BrowserGeneratedLoginResult,
  type BrowserResolveAccountInput,
} from "@nestor/contracts";
import { createBrowserPasswordRepository } from "@nestor/db";
import { createProfileStore } from "@nestor/db/job-store";
import { getJobStore } from "../job-store";
import { resolveDesktopUserDataDirectory } from "../../setup/user-data-directory";
import { PasswordVault } from "./password-vault";
import {
  type PasswordHost,
  PasswordsState,
  openVault,
} from "./passwords/passwords-state";
import {
  captureLater,
  pendingPrompt,
  forgetTab,
  pageNavigated,
  savePending,
  dismissPending,
  clearPasswords,
  expireOffers,
} from "./passwords/save-offers";
import {
  listPasswords,
  listAccountDrafts,
  autofill,
  fillAccountDraft,
  prepareAgentCredentials,
  generateAccountCredential,
  resolveAccountCredential,
} from "./passwords/account-logins";

export function listenForForms(passwords: PasswordsState, ipc: IpcMain): void {
  ipc.on("browser-password:captured", (event, input: unknown) => {
    void captureLater(passwords, event, input).catch(() => undefined);
  });
  ipc.on("browser-password:filled", (event, input: unknown) => {
    const parsed = BrowserPasswordFilledSchema.safeParse(input);
    if (!parsed.success) return;
    const fill = passwords.fills.get(parsed.data.requestId);
    if (fill && fill.frame === event.senderFrame) fill.resolve(parsed.data.ok);
  });
}

export class BrowserPasswords {
  private readonly passwords: PasswordsState;

  constructor(
    host: PasswordHost,
    vaultFactory = () =>
      new PasswordVault(
        createBrowserPasswordRepository(
          path.join(
            resolveDesktopUserDataDirectory(app),
            "browser-passwords.sqlite",
          ),
        ),
        safeStorage,
      ),
    profileSignInEmail = (): string | null => {
      const profile = createProfileStore(getJobStore()).read();
      return profile.applicationIdentity.preferredEmail ?? profile.email;
    },
  ) {
    this.passwords = new PasswordsState(host, vaultFactory, profileSignInEmail);
    expireOffers(this.passwords);
  }

  vault(): PasswordVault {
    return openVault(this.passwords);
  }

  attach(ipc: IpcMain): void {
    return listenForForms(this.passwords, ipc);
  }

  capture(
    event: Pick<IpcMainEvent, "sender" | "senderFrame">,
    input: unknown,
  ): Promise<void> {
    return captureLater(this.passwords, event, input);
  }

  prompt(tabId: string | null): BrowserPasswordPrompt | null {
    return pendingPrompt(this.passwords, tabId);
  }

  forget(tabId: string): void {
    return forgetTab(this.passwords, tabId);
  }

  navigation(tabId: string, url: string): void {
    return pageNavigated(this.passwords, tabId, url);
  }

  save(promptId: string): void {
    return savePending(this.passwords, promptId);
  }

  dismiss(promptId: string): void {
    return dismissPending(this.passwords, promptId);
  }

  clear(): void {
    return clearPasswords(this.passwords);
  }

  list(tabId?: string): BrowserPasswordsList {
    return listPasswords(this.passwords, tabId);
  }

  listAccountDrafts(tabId: string): BrowserPasswordsList {
    return listAccountDrafts(this.passwords, tabId);
  }

  autofill(
    tabId: string,
    credentialId: string,
    agent = false,
    target?: BrowserPasswordFieldTarget,
  ): Promise<boolean> {
    return autofill(this.passwords, tabId, credentialId, agent, target);
  }

  fillAccountDraft(
    tabId: string,
    credentialId: string,
    target: BrowserPasswordFieldTarget,
  ): Promise<boolean> {
    return fillAccountDraft(this.passwords, tabId, credentialId, target);
  }

  prepareAgentCredentials(tabId: string): Promise<boolean> {
    return prepareAgentCredentials(this.passwords, tabId);
  }

  generateAccountCredential(
    tabId: string,
    username: string,
    targets: BrowserPasswordFieldTarget[],
  ): Promise<BrowserGeneratedLoginResult> {
    return generateAccountCredential(this.passwords, tabId, username, targets);
  }

  resolveAccountCredential(
    tabId: string,
    input: BrowserResolveAccountInput,
  ): boolean {
    return resolveAccountCredential(this.passwords, tabId, input);
  }
}
