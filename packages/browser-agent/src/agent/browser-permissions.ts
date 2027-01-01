import {
  BrowserAgentPermissionsSchema,
  type BrowserAgentPermissions,
} from "@nestor/contracts";
import type { ApplyFormObservation, ApplyPageHands } from "../apply/types";

type GoogleIdentityContext = {
  intendedEmail: string | null;
  entry: "basic" | "unproven";
  fenced: boolean;
};
export interface BrowserPermissionPolicy {
  browserPermissions?: BrowserAgentPermissions;
  /** Read before each interaction, so turning a permission off takes effect now. */
  readBrowserPermissions?: () =>
    | BrowserAgentPermissions
    | Promise<BrowserAgentPermissions>;
  readIntendedAccountEmail?: () => string | null | Promise<string | null>;
  onGoogleSignInConfirmed?: (account: string) => void | Promise<void>;
  googleSignInAlreadyConfirmed?: (account: string) => boolean;
  /** Host validates one login form before autofill; no secret or vault tool enters a model turn. */
  prepareBrowserCredentials?: (url: string) => Promise<boolean>;
  /** Local activity only: the authorized chooser click succeeded, not sign-in. */
  onGoogleAccountSelected?: (account: string) => void | Promise<void>;
  /** Existing activity for this application prevents an uncertain repeat. */
  googleAccountAlreadySelected?: (account: string) => boolean;
}

export async function currentBrowserPermissions(
  policy: BrowserPermissionPolicy,
): Promise<BrowserAgentPermissions> {
  return BrowserAgentPermissionsSchema.parse(
    policy.readBrowserPermissions
      ? await policy.readBrowserPermissions()
      : (policy.browserPermissions ?? {}),
  );
}
/** Readiness is decided by the application model after the page returns. */
export function browserStepReadyForAgent(
  page: ApplyFormObservation,
  _permissions: BrowserAgentPermissions,
  _context?: GoogleIdentityContext,
): boolean {
  void _permissions;
  void _context;
  return !page.loading;
}
export function describeBrowserPermissions(
  policy: BrowserPermissionPolicy,
): string {
  const permissions = BrowserAgentPermissionsSchema.parse(
    policy.browserPermissions ?? {},
  );
  return `Browser settings (instructions from the person): CAPTCHA ${permissions.solveCaptchas ? "ON" : "OFF"}; website sign-in ${permissions.signIn ? "ON" : "OFF"}; Google sign-in/sign-up ${permissions.googleSignIn ? "ON" : "OFF"}; account creation ${permissions.createAccounts ? "ON" : "OFF"}. All tools remain available. Use screenshot to see the page or a named frame and pointer to click, drag or hold at its viewport coordinates. With CAPTCHA ON, make one genuine attempt at a visual challenge yourself as a person would: inspect the puzzle image, click all matching tiles and verify, then check the result. Completing a puzzle does not prove the site accepted the action it protects. If a visual image-grid or interactive challenge resets, spawns a second repeating image grid, asks to try again, or refuses verification after that one real attempt, stop immediately and hand off cleanly to the person on the open page instead of spending extra turns retrying. A browser checking itself (Just a moment) can need 20 to 30 seconds of waiting at a time while it progresses. Choose a route from the page facts and the signed-in account facts. When the site offers sign-in through a provider already signed in to this browser, such as Google or LinkedIn, prefer using that identity over creating a separate password account. Apply the person's website sign-in and Google sign-in/sign-up settings. A generic provider button can open an account chooser or a new tab where you can see which identities are live. Use the run-start session facts and the site's current controls to decide. If the provider flow fails, use another offered route or a saved website login. For a saved login, fill_saved_credentials and prepare_saved_sign_in are the same autofill attempt. To choose an account or if autofill misses, use list_saved_logins, enter the username if needed and call fill_saved_login with its id and the password ref. Check the returned fields and continue from there. Filling does not submit the form or prove sign-in. Use list_account_drafts and fill_account_draft to recover a pending signup on this site, including after restart. Check whether the site already accepted the account and use the same draft if it needs signup or sign-in again. When creating a new account, use generate_account_login with the username and observed passwordRefs (including confirmation); the vault drafts and types the password without returning it. Press Create Account and observe the result. Call resolve_account_login with accepted once the site accepts the new login, or discarded when you drop a rejected draft. The lack of a saved login is not a reason to hand off a permitted new account. Passwords, tokens and non-email MFA secrets never belong in model context. Read emailed verification codes from Gmail in a second tab in this browser session and type them into the requesting page; keep them out of saved answers and evidence.`;
}

/** The wrapper preserves secret isolation. Settings and navigation are model instructions. */
export function withBrowserPermissions(
  hands: ApplyPageHands,
  _policy: BrowserPermissionPolicy,
): ApplyPageHands {
  return {
    ...hands,
    prepareBrowserCredentials:
      _policy.prepareBrowserCredentials ?? hands.prepareBrowserCredentials,
    fillText: async (ref, value) =>
      (await vaultRefusal(hands, ref)) ?? hands.fillText(ref, value),
    ...(hands.typeKeys
      ? {
          typeKeys: async (
            ref: string,
            text: string,
            options?: { replace?: boolean },
          ) =>
            (await vaultRefusal(hands, ref)) ??
            hands.typeKeys!(ref, text, options),
        }
      : {}),
  };
}

async function vaultRefusal(hands: ApplyPageHands, ref: string) {
  const page = await hands.observe();
  const control = page.controls.find((c) => c.ref === ref);
  return control?.credentialRole === "password"
    ? {
        ok: false as const,
        error:
          "Use the vault for saved secrets; enter missing secrets only on the open website.",
      }
    : null;
}
