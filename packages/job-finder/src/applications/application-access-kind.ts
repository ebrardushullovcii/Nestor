import type { ApplyBlocker } from "@nestor/browser-agent";
import type { NeedsYouKind } from "@nestor/contracts";

export function accessKind(
  blocker: ApplyBlocker | null | undefined,
): Exclude<NeedsYouKind, "question"> | null {
  if (blocker?.code === "person_step_required" && blocker.requiresPerson)
    return "other";
  return (blocker?.code === "browser_blocked" ||
    blocker?.code === "security_challenge") &&
    blocker.requiresPerson
    ? "captcha"
    : blocker?.code === "multi_factor_required"
      ? "mfa"
      : blocker?.code === "site_login_required" ||
          blocker?.code === "account_creation_required"
        ? "sign_in"
        : null;
}
