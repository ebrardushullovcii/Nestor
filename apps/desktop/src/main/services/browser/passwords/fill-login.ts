import { randomUUID } from "node:crypto";
import type { WebFrameMain } from "electron";
import {
  BrowserPasswordFormsSchema,
  type BrowserPasswordFieldTarget,
} from "@nestor/contracts";
import type { PasswordValue } from "../password-vault";
import { passwordOriginsMatch } from "../password-origin";
import { readPasswordForms } from "../password-form";
import type {
  PasswordsState} from "./passwords-state";
import {
  type PasswordPage,
  openVault,
  pageOf,
} from "./passwords-state";

/** Whether this frame shows a sign-in form that belongs to the saved login. */
async function frameTakesLogin(
  page: PasswordPage,
  frame: WebFrameMain,
  origin: string,
  agent: boolean,
  target?: BrowserPasswordFieldTarget,
): Promise<boolean> {
  if (
    target?.frame &&
    (new URL(frame.url).origin !== target.frame.origin ||
      new URL(frame.url).pathname !== target.frame.pathname)
  )
    return false;
  if (!passwordOriginsMatch(page.contents.getURL(), frame.url, origin, origin))
    return false;
  if (target) return true;
  let forms: ReturnType<typeof BrowserPasswordFormsSchema.parse>;
  try {
    forms = BrowserPasswordFormsSchema.parse(
      await frame.executeJavaScript(`(${readPasswordForms.toString()})()`),
    );
  } catch {
    return false;
  }
  if (!forms.length || (agent && (forms.length !== 1 || !forms[0]?.login)))
    return false;
  return forms.every((form) =>
    passwordOriginsMatch(
      page.contents.getURL(),
      frame.url,
      form.action,
      origin,
    ),
  );
}

/** Hands the login to the page's own isolated script and waits for its answer. */
function sendFill(
  passwords: PasswordsState,
  tabId: string,
  frame: WebFrameMain,
  fill: PasswordValue & {
    agent: boolean;
    target?: BrowserPasswordFieldTarget;
    fallbackUsername?: string;
  },
): Promise<boolean> {
  const requestId = randomUUID();
  return new Promise<boolean>((resolve) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      passwords.fills.delete(requestId);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), 2000);
    passwords.fills.set(requestId, { tabId, frame, resolve: finish });
    try {
      frame.send("browser-password:fill", { requestId, ...fill });
    } catch {
      finish(false);
    }
  });
}

/** The person's own email, for a saved login that has no user name. */
function fallbackEmail(passwords: PasswordsState): string | undefined {
  const email = passwords.profileSignInEmail()?.trim();
  return email &&
    email.length <= 1000 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? email
    : undefined;
}

export async function fillCredential(
  passwords: PasswordsState,
  tabId: string,
  credentialId: string,
  agent: boolean,
  target?: BrowserPasswordFieldTarget,
  draft?: PasswordValue,
): Promise<boolean> {
  const page = pageOf(passwords, tabId);
  const saved =
    draft ??
    openVault(passwords)
      .list()
      .find((row) => row.id === credentialId);
  if (!page || !saved) return false;
  const { origin } = saved;
  for (const frame of page.contents.mainFrame.framesInSubtree) {
    if (!(await frameTakesLogin(page, frame, origin, agent, target))) continue;
    // Recheck after awaiting the frame. The isolated preload checks once more
    // synchronously before writing; secret values never enter an evaluated script.
    if (
      !pageOf(passwords, tabId) ||
      !passwordOriginsMatch(
        page.contents.getURL(),
        frame.url,
        origin,
        origin,
      ) ||
      (agent && !target && openVault(passwords).list(origin).length !== 1)
    )
      return false;
    const fallbackUsername =
      agent && !saved.username.trim() ? fallbackEmail(passwords) : undefined;
    const value = draft ?? openVault(passwords).read(credentialId);
    if (!value || value.origin !== origin) return false;
    return sendFill(passwords, tabId, frame, {
      ...value,
      agent,
      ...(target ? { target } : {}),
      ...(fallbackUsername ? { fallbackUsername } : {}),
    });
  }
  return false;
}
