import type {
  ApplyExecutionResult,
  BrowserSessionState,
  DiscoveryRunResult,
  JobSource,
} from "@nestor/contracts";
import { browserDisplayUrl } from "../embedded/page-lifecycle/browser-navigation";
import { WAITING_PAGE_ENDS } from "./waiting-page-rules";
import type { ActivityState } from "./activity-state";

export function flagSession(
  activity: ActivityState,
  session: BrowserSessionState,
): BrowserSessionState {
  if (session.status === "login_required")
    activity.browser.requestAttention({
      kind: "sign_in",
      title: "Sign in to continue",
      detail:
        "This site needs you to sign in. Your password stays with you; the agent picks up again afterwards.",
    });
  return session;
}

export function flagResult(
  activity: ActivityState,
  result: ApplyExecutionResult,
  tabId?: string | null,
  siteLabel?: string,
): ApplyExecutionResult {
  // Only a page left waiting on the person asks for them. A failed run's
  // blocker (a stuck form, a dropped model call) or an own_browser handoff
  // is closing its tab; a banner saying the page needs a human misreports it.
  if (WAITING_PAGE_ENDS.has(result.state)) return result;
  const code = result.blocker?.code;
  if (code === "browser_blocked") return result;
  const userActionKind = result.blocker?.userActionKind ?? null;
  const detail =
    result.blocker?.summary?.trim() ||
    result.blocker?.detail?.trim() ||
    result.summary?.trim() ||
    "";
  if (
    code === "site_login_required" ||
    userActionKind === "login" ||
    userActionKind === "signup" ||
    userActionKind === "existing_account_choice"
  )
    activity.browser.requestAttention(
      {
        kind: "sign_in",
        title: siteLabel
          ? `Sign in to continue: ${siteLabel}`.slice(0, 160)
          : "Sign in to continue",
        detail:
          "This application needs you to sign in. Your password stays with you; Job Finder carries on by itself once you're in.",
      },
      tabId,
    );
  else if (
    (code === "requires_manual_review" ||
      userActionKind === "captcha" ||
      userActionKind === "mfa" ||
      userActionKind === "email_verification" ||
      userActionKind === "manual_upload" ||
      userActionKind === "other") &&
    detail
  )
    activity.browser.requestAttention(
      {
        kind: "challenge",
        title: "This page needs a human",
        detail,
      },
      tabId,
    );
  return result;
}

export function attachParkedTab(
  activity: ActivityState,
  result: DiscoveryRunResult,
  claimedTabIds: readonly string[] = [],
  siteLabel = result.querySummary,
): DiscoveryRunResult {
  const parked = result.agentMetadata?.parkedTab;
  if (!parked) return result;
  // The run's own tab is the parked one: the runtime leaves it open, and
  // the tab it claimed through the automation connection is that page.
  // A displayed URL can also belong to a draft or another person's tab.
  // Use it only to distinguish pages inside this operation's own claim.
  const state = activity.browser.getState();
  const parkedDisplayUrl = browserDisplayUrl(parked.url);
  const claimed = state.tabs.filter((candidate) =>
    claimedTabIds.includes(candidate.id),
  );
  const tab =
    claimed.find((candidate) => candidate.url === parkedDisplayUrl) ??
    claimed.at(-1);
  const attention = {
    kind:
      result.agentMetadata?.accessBlockerReason === "auth_required"
        ? "sign_in"
        : "challenge",
    title:
      result.agentMetadata?.accessBlockerReason === "auth_required"
        ? `Sign in to continue: ${siteLabel}`
        : `This page needs you: ${siteLabel}`,
    detail:
      result.warning ??
      "Finish the step in this browser tab; Job Finder carries on with this source by itself.",
  } as const;
  if (tab) activity.browser.parkTab(tab.id, attention);
  else activity.browser.requestAttention(attention, null);
  return {
    ...result,
    agentMetadata: result.agentMetadata
      ? {
          ...result.agentMetadata,
          parkedTab: {
            ...parked,
            tabId: tab?.id ?? null,
            title: tab?.title ?? null,
          },
        }
      : null,
  };
}

export async function flagAfter<T>(
  activity: ActivityState,
  source: JobSource,
  work: Promise<T>,
) {
  const result = await work;
  await activity.runtime.getSessionState(source).then(
    (...args) => flagSession(activity, ...args),
    () => undefined,
  );
  return result;
}
