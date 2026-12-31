import {
  DiscoveryPageReadError,
  type ApplyExecutionResult,
} from "@nestor/contracts";
import { classifySourceAccess } from "../../page/source-access-probe";

export function sent(result: ApplyExecutionResult) {
  // Older hosts can return the final action's outcome directly.
  return (
    !!result.submittedAt ||
    [result.state, result.outcome].some(
      (value) => value === "submitted" || String(value) === "outcome_uncertain",
    )
  );
}

/**
 * A result from the paired browser names the profile that holds it, whatever
 * state it reached: Ready, a question-only pause, a site step or a failure.
 * The application service keeps it with the attempt, so waiting, a restart
 * and an explicit reopen all return to that browser instead of the built-in
 * one. A confirmed send needs no browser.
 */
export function ownedBy(
  result: ApplyExecutionResult,
  browserId: string,
): ApplyExecutionResult {
  return result.state === "submitted"
    ? result
    : { ...result, companionBrowserId: browserId };
}

export function shouldAutoSwitchBlocker(
  blocker: ApplyExecutionResult["blocker"],
): blocker is NonNullable<ApplyExecutionResult["blocker"]> {
  return (
    blocker?.code === "browser_blocked" ||
    blocker?.code === "site_login_required" ||
    blocker?.code === "application_page_unreachable" ||
    (blocker?.code === "requires_manual_review" &&
      blocker.userActionKind === "captcha")
  );
}

export function shouldAutoSwitchReadError(error: unknown): boolean {
  if (error instanceof DiscoveryPageReadError) return error.status >= 400;
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError") return false;
  if (/Only website pages can be read/iu.test(error.message)) return false;
  return /\b(?:net::ERR_[A-Z0-9_]+|ERR_[A-Z0-9_]+|ECONN\w+|ETIMEDOUT|timeout|timed out|navigation|blocked|forbidden|access denied|challenge|captcha|too many redirects|connection|unreachable|refused|reset)\b/iu.test(
    `${error.name} ${error.message}`,
  );
}

export async function isBlockedRenderedPage(
  requestedUrl: string,
  page: { html: string; finalUrl: string; visibleText?: string },
): Promise<boolean> {
  const currentUrl = page.finalUrl || requestedUrl;
  let expectedOrigin: string;
  try {
    const parsed = new URL(currentUrl);
    if (!["http:", "https:"].includes(parsed.protocol)) return false;
    expectedOrigin = `${parsed.origin}/`;
  } catch {
    return false;
  }
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/iu.exec(page.html);
  const title = (titleMatch?.[1] ?? "").replace(/\s+/gu, " ").trim();
  const visible = (
    page.visibleText?.trim()
      ? page.visibleText
      : page.html
          .replace(
            /<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/giu,
            " ",
          )
          .replace(/<[^>]+>/gu, " ")
  )
    .replace(/\s+/gu, " ")
    .trim();
  const combined = [title, visible].filter(Boolean).join(" ");
  const shortChallengeSurface = visible.length <= 2_500;
  const challengeTextPattern =
    /\b(?:captcha|verify you are human|human verification|security check|checking your browser|just a moment|attention required|access denied|enable javascript and cookies to continue|pardon our interruption|bot verification|verify that you are not a robot)\b/iu;
  const challengeFramePattern =
    /<iframe\b[^>]*\bsrc\s*=\s*["'][^"']*(?:captcha|recaptcha|hcaptcha|turnstile)[^"']*["']/iu;
  const mfaPattern =
    /\b(?:verification code|security code|two-factor|2fa|one-time code)\b/iu;
  const passwordInputPattern =
    /<input\b[^>]*\btype\s*=\s*(?:["']password["']|password\b)/iu;
  try {
    const probe = await classifySourceAccess({
      currentUrl,
      input: { expectedOrigin },
      readSignals: () =>
        Promise.resolve({
          passwordControl:
            shortChallengeSurface && passwordInputPattern.test(page.html),
          loginControl: /\b(?:log[ -]?in|sign[ -]?in)\b/iu.test(combined),
          captchaChallenge:
            shortChallengeSurface &&
            (challengeTextPattern.test(combined) ||
              challengeFramePattern.test(page.html)),
          mfaChallenge: shortChallengeSurface && mfaPattern.test(combined),
          signOutControl: /\b(?:log[ -]?out|sign[ -]?out)\b/iu.test(combined),
          accountMenuControl: false,
          profileControl: false,
        }),
    });
    return probe.state === "blocked";
  } catch {
    return false;
  }
}
