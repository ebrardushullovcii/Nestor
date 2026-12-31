import {
  BrowserPasswordFormsSchema,
  type BrowserPasswordFieldTarget,
  type BrowserPasswordsList,
  type BrowserGeneratedLoginResult,
  type BrowserResolveAccountInput,
} from "@nestor/contracts";
import { passwordOrigin, passwordOriginsMatch } from "../password-origin";
import { readPasswordForms } from "../password-form";
import type { PasswordsState} from "./passwords-state";
import { openVault, pageOf } from "./passwords-state";
import { fillCredential } from "./fill-login";

export function listPasswords(
  passwords: PasswordsState,
  tabId?: string,
): BrowserPasswordsList {
  const vault = openVault(passwords);
  if (!vault.available())
    return {
      available: false,
      message:
        "Secure password storage is unavailable. Enable your operating system keychain and restart Nestor.",
      credentials: [],
    };
  const origin = tabId
    ? passwordOrigin(pageOf(passwords, tabId)?.contents.getURL() ?? "")
    : undefined;
  return {
    available: true,
    message: null,
    credentials: origin === null ? [] : vault.list(origin),
  };
}

export function listAccountDrafts(
  passwords: PasswordsState,
  tabId: string,
): BrowserPasswordsList {
  const origin = passwordOrigin(
    pageOf(passwords, tabId)?.contents.getURL() ?? "",
  );
  const credentials = origin
    ? openVault(passwords).listAccountDrafts(origin)
    : [];
  for (const entry of credentials)
    rememberDraftOrigin(passwords, tabId, entry.id, entry.origin);
  return { available: true, message: null, credentials };
}

export function rememberDraftOrigin(
  passwords: PasswordsState,
  tabId: string,
  id: string,
  origin: string,
): void {
  const origins =
    passwords.draftOrigins.get(tabId) ?? new Map<string, string>();
  origins.set(id, origin);
  passwords.draftOrigins.set(tabId, origins);
}

export function autofill(
  passwords: PasswordsState,
  tabId: string,
  credentialId: string,
  agent = false,
  target?: BrowserPasswordFieldTarget,
): Promise<boolean> {
  return fillCredential(passwords, tabId, credentialId, agent, target);
}

export async function fillAccountDraft(
  passwords: PasswordsState,
  tabId: string,
  credentialId: string,
  target: BrowserPasswordFieldTarget,
): Promise<boolean> {
  const origin = passwordOrigin(
    pageOf(passwords, tabId)?.contents.getURL() ?? "",
  );
  const draft =
    origin && openVault(passwords).readAccountDraft(origin, credentialId);
  if (!origin || !draft) return false;
  rememberDraftOrigin(passwords, tabId, credentialId, origin);
  return fillCredential(passwords, tabId, credentialId, true, target, draft);
}

export async function prepareAgentCredentials(
  passwords: PasswordsState,
  tabId: string,
): Promise<boolean> {
  try {
    const matches = listPasswords(passwords, tabId).credentials;
    if (matches.length > 1) {
      const page = pageOf(passwords, tabId);
      if (!page) return false;
      const origin = matches[0]!.origin;
      for (const frame of page.contents.mainFrame.framesInSubtree) {
        if (
          !passwordOriginsMatch(
            page.contents.getURL(),
            frame.url,
            origin,
            origin,
          )
        )
          continue;
        const parsed = BrowserPasswordFormsSchema.safeParse(
          await frame.executeJavaScript(`(${readPasswordForms.toString()})()`),
        );
        if (
          parsed.success &&
          parsed.data.length === 1 &&
          parsed.data[0]?.login &&
          passwordOriginsMatch(
            page.contents.getURL(),
            frame.url,
            parsed.data[0].action,
            origin,
          )
        ) {
          passwords.host.chooseAccount?.(tabId);
          break;
        }
      }
      return false;
    }
    return matches.length === 1
      ? await autofill(passwords, tabId, matches[0]!.id, true)
      : false;
  } catch {
    return false;
  }
}

/** Fill the model-named fields from an encrypted draft and return its metadata. */
export async function generateAccountCredential(
  passwords: PasswordsState,
  tabId: string,
  username: string,
  targets: BrowserPasswordFieldTarget[],
): Promise<BrowserGeneratedLoginResult> {
  const page = pageOf(passwords, tabId);
  const origin = page ? passwordOrigin(page.contents.getURL()) : null;
  const failed = (message: string): BrowserGeneratedLoginResult => ({
    ok: false,
    credentialId: null,
    origin,
    username,
    message,
  });
  if (!page || !origin || !targets.length)
    return failed(
      "The account page or named password fields are unavailable; observe again.",
    );
  try {
    const credentialId = openVault(passwords).generateAccountDraft(
      origin,
      username,
    );
    rememberDraftOrigin(passwords, tabId, credentialId, origin);
    for (const target of targets)
      if (!(await fillAccountDraft(passwords, tabId, credentialId, target)))
        return {
          credentialId,
          origin,
          username,
          ok: false,
          message:
            "The vault kept the login as a draft, but a named field changed. Observe and call generate_account_login again with the current refs to reuse the draft.",
        };
    return {
      ok: true,
      credentialId,
      origin,
      username,
      message:
        "The vault filled the named fields from a draft. Press the site's account-creation control, observe the result, and use resolve_account_login to save an accepted login or discard a rejected one.",
    };
  } catch {
    return failed(
      "The vault could not generate or fill this login. Retry the tool or report the vault error; no secret was returned.",
    );
  }
}

export function resolveAccountCredential(
  passwords: PasswordsState,
  tabId: string,
  input: BrowserResolveAccountInput,
): boolean {
  const { credentialId, outcome } = input;
  const page = pageOf(passwords, tabId);
  if (!page) return false;
  const origins = passwords.draftOrigins.get(tabId);
  const origin =
    origins?.get(credentialId) ?? passwordOrigin(page.contents.getURL());
  if (!origin) return false;
  const resolved = openVault(passwords).resolveAccountDraft(
    origin,
    credentialId,
    outcome === "accepted",
  );
  if (resolved) {
    origins?.delete(credentialId);
    if (outcome === "accepted") passwords.host.changed();
  }
  return resolved;
}
