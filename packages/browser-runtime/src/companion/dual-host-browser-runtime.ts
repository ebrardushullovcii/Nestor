import { AsyncLocalStorage } from "node:async_hooks";
import {
  DiscoveryPageReadError,
  type ApplyExecutionResult,
  type ExternalBrowserPreference,
  type JobSource,
} from "@nestor/contracts";
import type {
  BrowserSessionRuntime,
  ExecuteApplicationFlowInput,
} from "../runtime-types";
import { classifySourceAccess } from "../source-access-probe";
import {
  offlineDetail,
  paused,
  type CompanionBrowserRuntime,
} from "./companion-browser-runtime";
import type { CompanionPinnedState } from "./companion-transport";

type Host = "built_in" | "companion";
export interface AutoSwitchEvent {
  applicationPageBindingKey: string | undefined;
  reason: NonNullable<ApplyExecutionResult["blocker"]>["code"];
  browserId: string;
  browserName: string | null;
  profileLabel: string | null;
}
export interface DualHostBrowserRuntimeOptions {
  builtIn: BrowserSessionRuntime & { close?: () => Promise<void> };
  companion: BrowserSessionRuntime &
    Pick<
      CompanionBrowserRuntime,
      "getPinnedState" | "ensurePinnedConnected"
    > & {
      close?: () => Promise<void>;
    };
  getPreference: () => ExternalBrowserPreference;
  onAutoSwitch?: (event: AutoSwitchEvent) => void | Promise<void>;
}
export interface DualHostBrowserRuntime extends BrowserSessionRuntime {
  close(): Promise<void>;
}
function sent(result: ApplyExecutionResult) {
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
function ownedBy(
  result: ApplyExecutionResult,
  browserId: string,
): ApplyExecutionResult {
  return result.state === "submitted"
    ? result
    : { ...result, companionBrowserId: browserId };
}
function shouldAutoSwitchBlocker(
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
function shouldAutoSwitchReadError(error: unknown): boolean {
  if (error instanceof DiscoveryPageReadError) return error.status >= 400;
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError") return false;
  if (/Only website pages can be read/iu.test(error.message)) return false;
  return /\b(?:net::ERR_[A-Z0-9_]+|ERR_[A-Z0-9_]+|ECONN\w+|ETIMEDOUT|timeout|timed out|navigation|blocked|forbidden|access denied|challenge|captcha|too many redirects|connection|unreachable|refused|reset)\b/iu.test(
    `${error.name} ${error.message}`,
  );
}
async function isBlockedRenderedPage(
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
export function createDualHostBrowserRuntime({
  builtIn,
  companion,
  getPreference,
  onAutoSwitch,
}: DualHostBrowserRuntimeOptions): DualHostBrowserRuntime {
  const bindingHost = new Map<string, Host>();
  const sendAttempted = new Map<string, symbol | "native">();
  const scope = new AsyncLocalStorage<string>();
  const hosts = { built_in: builtIn, companion };
  const keyOf = (source: JobSource, key?: string) =>
    key ?? scope.getStore() ?? source;
  const hostOf = (source: JobSource, key?: string) =>
    bindingHost.get(keyOf(source, key)) ??
    (getPreference().mode === "always_external" ? "companion" : "built_in");
  const host = (source: JobSource, key?: string) => hosts[hostOf(source, key)];
  const mark = (key: string) => {
    if (sendAttempted.get(key) !== "native") sendAttempted.set(key, Symbol());
  };
  const tracked = (
    input: ExecuteApplicationFlowInput,
    key: string,
    companion: Parameters<
      ExecuteApplicationFlowInput["prepareApplicationForm"]
    >[0]["companion"],
  ): ExecuteApplicationFlowInput => ({
    ...input,
    async prepareApplicationForm(args) {
      // The continuation of an existing send can use the generic press hand.
      const session = new Proxy(args.session, {
        get(target, property, receiver) {
          if (property !== "clickElement")
            return Reflect.get(target, property, receiver) as unknown;
          return (ref: string, options?: { applicationSend: boolean }) => {
            if (options?.applicationSend) mark(key);
            return target.clickElement(ref, options);
          };
        },
      });
      const result = await input.prepareApplicationForm({
        ...args,
        session,
        ...(companion ? { companion } : {}),
      });
      if (sent(result)) mark(key);
      return result;
    },
  });
  const move = (previous: string, next: string, owner: Host) => {
    bindingHost.delete(previous);
    bindingHost.set(next, owner);
    if (sendAttempted.get(previous) === "native")
      sendAttempted.set(next, "native");
    else if (sendAttempted.has(previous)) mark(next);
  };
  const pinAccess = (
    preference: ExternalBrowserPreference,
    signal?: AbortSignal,
  ) => {
    const matchesPreference = (pin: CompanionPinnedState) => {
      const latestPreference = getPreference();
      return Boolean(
        pin.pinnedBrowserId &&
        (!preference.pinnedBrowserId ||
          preference.pinnedBrowserId === pin.pinnedBrowserId) &&
        (!latestPreference.pinnedBrowserId ||
          latestPreference.pinnedBrowserId === pin.pinnedBrowserId),
      );
    };
    const online = (pin = companion.getPinnedState()) =>
      pin.connected && matchesPreference(pin) ? pin : null;
    const ensureOnline = async () => {
      const current = companion.getPinnedState();
      if (online(current)) return current;
      if (
        !matchesPreference(current) ||
        !companion.ensurePinnedConnected ||
        signal?.aborted
      )
        return null;
      const next = await companion.ensurePinnedConnected({ signal });
      if (signal?.aborted) return null;
      return online(next);
    };
    const unavailable = () => {
      const state = companion.getPinnedState();
      const latestPreference = getPreference();
      return (preference.pinnedBrowserId &&
        state.pinnedBrowserId !== preference.pinnedBrowserId) ||
        (latestPreference.pinnedBrowserId &&
          state.pinnedBrowserId !== latestPreference.pinnedBrowserId)
        ? "The pinned profile changed. Select the browser profile for this application and try again."
        : offlineDetail(state);
    };
    return { online, ensureOnline, unavailable };
  };
  // A native press in a retained built-in tab also consumes the switch opportunity.
  const off = builtIn.onApplicationSendPressed?.(({ resultId }) =>
    sendAttempted.set(resultId, "native"),
  );
  const runtime: DualHostBrowserRuntime = {
    ...builtIn,
    ...(builtIn.readRenderedPage || companion.readRenderedPage
      ? {
          async readRenderedPage(url, options) {
            const preference = getPreference();
            const mode = preference.mode;
            const readBuiltIn = () => {
              if (!builtIn.readRenderedPage)
                throw new Error("Rendered page reading is unavailable.");
              return builtIn.readRenderedPage(url, options);
            };
            if (mode === "built_in_only") return readBuiltIn();
            const access = pinAccess(preference, options?.signal);
            if (mode === "always_external") {
              if (!preference.pinnedBrowserId) return readBuiltIn();
              options?.signal?.throwIfAborted();
              const pin = await access.ensureOnline();
              options?.signal?.throwIfAborted();
              if (!pin || !companion.readRenderedPage)
                throw new Error(access.unavailable());
              return companion.readRenderedPage(url, options);
            }
            const tryCompanion = async () => {
              if (
                options?.signal?.aborted ||
                !preference.pinnedBrowserId ||
                !companion.readRenderedPage
              )
                return null;
              const pin = await access.ensureOnline().catch(() => null);
              if (options?.signal?.aborted) options.signal.throwIfAborted();
              if (!pin) return null;
              try {
                return await companion.readRenderedPage(url, options);
              } catch (companionError) {
                if (options?.signal?.aborted) throw companionError;
                return null;
              }
            };
            let builtInResult: {
              html: string;
              finalUrl: string;
              visibleText?: string;
            };
            try {
              builtInResult = await readBuiltIn();
            } catch (builtInError) {
              if (
                options?.signal?.aborted ||
                !shouldAutoSwitchReadError(builtInError)
              )
                throw builtInError;
              const switched = await tryCompanion();
              if (switched) return switched;
              throw builtInError;
            }
            if (
              !options?.signal?.aborted &&
              preference.pinnedBrowserId &&
              companion.readRenderedPage &&
              (await isBlockedRenderedPage(url, builtInResult))
            ) {
              const switched = await tryCompanion();
              if (switched) return switched;
            } else if (
              options?.ready &&
              !options.signal?.aborted &&
              preference.pinnedBrowserId &&
              !options.ready(builtInResult.html)
            ) {
              // A successful navigation can still be an unmounted shell.
              // Use the caller's existing readiness hint on both documents.
              const switched = await tryCompanion();
              if (switched && options.ready(switched.html)) return switched;
            }
            return builtInResult;
          },
        }
      : {}),
    ...(companion.discoveryTabs
      ? {
          discoveryTabs: {
            ...companion.discoveryTabs,
            async reopen(site, verification, retry) {
              const preference = getPreference();
              if (
                !preference.pinnedBrowserId ||
                preference.mode === "built_in_only"
              )
                return null;
              const access = pinAccess(preference);
              if (!(await access.ensureOnline()))
                throw new Error(access.unavailable());
              return (
                companion.discoveryTabs?.reopen?.(site, verification, retry) ??
                null
              );
            },
          },
        }
      : {}),
    async closeParkedTab(source, tab) {
      if (tab.tabId && companion.discoveryTabs?.has(tab.tabId))
        return companion.discoveryTabs.release(tab.tabId);
      await builtIn.closeParkedTab?.(source, tab);
    },
    ...(builtIn.runAgentDiscovery || companion.runAgentDiscovery
      ? {
          async runAgentDiscovery(source, options) {
            const preference = getPreference();
            const { mode, pinnedBrowserId } = preference;
            const { signal } = options;
            signal?.throwIfAborted();
            const access = pinAccess(preference, signal);
            const external = async (
              next: typeof options,
              previousReason?: string | null,
            ) => {
              const pin = await access.ensureOnline();
              signal?.throwIfAborted();
              if (!pin || !companion.runAgentDiscovery)
                throw new Error(access.unavailable());
              return companion.runAgentDiscovery(source, {
                ...next,
                companion: {
                  state: "active",
                  afterRenderedRead: !!next.afterRenderedRead,
                  ...(previousReason ? { previousReason } : {}),
                },
              });
            };
            const auto = mode === "auto_switch_on_issue" && !!pinnedBrowserId;
            if (
              (mode === "always_external" && pinnedBrowserId) ||
              (auto &&
                (options.afterRenderedRead || options.resumeDiscoveryTabId))
            )
              return external(options);
            if (!builtIn.runAgentDiscovery)
              throw new Error("Interactive search is unavailable.");
            let checkpoint = options.resumeCheckpoint;
            let requested = false;
            const first = await builtIn.runAgentDiscovery(
              source,
              auto
                ? {
                    ...options,
                    companion: {
                      state: "available",
                      requestContinuation() {
                        requested = true;
                      },
                    },
                    onCheckpoint(value) {
                      checkpoint = value;
                      return options.onCheckpoint?.(value);
                    },
                  }
                : options,
            );
            const blocked = first.agentMetadata?.accessBlockerReason;
            if (
              !auto ||
              (!requested &&
                blocked !== "auth_required" &&
                blocked !== "site_protection")
            )
              return first;
            const parked = first.agentMetadata?.parkedTab;
            let switched = false;
            try {
              const second = await external(
                {
                  ...options,
                  ...(checkpoint ? { resumeCheckpoint: checkpoint } : {}),
                },
                first.agentMetadata?.phaseCompletionReason,
              );
              switched = true;
              if (!first.jobs.length) return second;
              const jobs = new Map(
                first.jobs.map((job) => [job.canonicalUrl, job]),
              );
              for (const job of second.jobs) jobs.set(job.canonicalUrl, job);
              return {
                ...second,
                startedAt: first.startedAt,
                jobs: [...jobs.values()],
              };
            } catch (error) {
              // A connected profile can still fail to open or attach a tab.
              // Preserve the original handoff and any jobs already collected.
              if (
                !signal?.aborted &&
                !(error instanceof Error && error.name === "AbortError") &&
                !switched &&
                (parked?.tabId || (requested && first.jobs.length))
              )
                return first;
              throw error;
            } finally {
              if (parked?.tabId && (signal?.aborted || switched))
                await builtIn
                  .closeParkedTab?.(source, parked)
                  .catch(() => undefined);
            }
          },
        }
      : {}),
    getSessionState: (source) => builtIn.getSessionState(source),
    async openSession(source, options) {
      const preference = getPreference();
      if (
        options?.targetUrl &&
        preference.mode === "always_external" &&
        preference.pinnedBrowserId
      ) {
        const access = pinAccess(preference);
        if (!(await access.ensureOnline()))
          throw new Error(access.unavailable());
        return companion.openSession(source, options);
      }
      return builtIn.openSession(source, options);
    },
    runDiscovery: (source, preferences) =>
      builtIn.runDiscovery(source, preferences),
    async close() {
      off?.();
      await Promise.all([builtIn.close?.(), companion.close?.()]);
      bindingHost.clear();
    },
    async closeSession(source) {
      const [state] = await Promise.all([
        builtIn.closeSession(source),
        companion.closeSession(source),
      ]);
      // A source session can close while either host still owns a waiting form.
      return state;
    },
    async executeEasyApply(source, input) {
      const preference = getPreference();
      if (preference.mode === "always_external")
        return companion.executeEasyApply(source, input);
      return builtIn.executeEasyApply(source, input);
    },
    isReopenedAccessPage(source, key) {
      return host(source, key).isReopenedAccessPage?.(source, key) ?? false;
    },
    async openApplicationHandoff(source, key, input) {
      const preference = getPreference();
      if (preference.mode === "built_in_only" ||
          (preference.mode === "auto_switch_on_issue" && !input.companionBrowserId))
        return false;
      const access = pinAccess(preference);
      const pin = await access.ensureOnline();
      if (!pin?.pinnedBrowserId || !companion.openApplicationHandoff)
        throw new Error(access.unavailable());
      const opened = await companion.openApplicationHandoff(source, key, {
        ...input,
        companionBrowserId: input.companionBrowserId ?? pin.pinnedBrowserId,
      });
      if (!opened) throw new Error("Could not reopen the application in the paired browser.");
      bindingHost.set(key, "companion");
      return true;
    },
    async executeApplicationFlow(source, input, options) {
      const key = input.applicationPageBindingKey ?? source;
      const preference = getPreference();
      const mode = preference.mode;
      const selectedBrowser = preference.pinnedBrowserId;
      const existing = bindingHost.get(key);
      const owner =
        existing ?? (mode === "always_external" ||
          (mode === "auto_switch_on_issue" && input.companionBrowserId)
          ? "companion" : "built_in");
      const run = (which: Host, flow: ExecuteApplicationFlowInput) => {
        bindingHost.set(key, which);
        return scope.run(key, () =>
          hosts[which].executeApplicationFlow(source, flow, options),
        );
      };
      const { online, ensureOnline, unavailable } = pinAccess(
        preference,
        options?.signal,
      );
      if (owner === "companion") {
        if (options?.signal?.aborted)
          return {
            ...paused("Application stopped."),
            summary: "Application stopped.",
            state: "cancelled",
            nextActionLabel: null,
          };
        const pin = await ensureOnline();
        if (!pin?.pinnedBrowserId) {
          if (options?.signal?.aborted)
            return {
              ...paused("Application stopped."),
              summary: "Application stopped.",
              state: "cancelled",
              nextActionLabel: null,
            };
          return {
            ...paused(unavailable()),
            ...(input.companionBrowserId ? { companionBrowserId: input.companionBrowserId } : {}),
          };
        }
        if (input.companionBrowserId && input.companionBrowserId !== pin.pinnedBrowserId)
          return {
            ...paused("Select the browser profile that holds this application, then try again."),
            companionBrowserId: input.companionBrowserId,
          };
        return ownedBy(await run("companion", input), pin.pinnedBrowserId);
      }
      const request: { entryUrl?: string | null; settledPress?: symbol } = {};
      const result = await run(
        "built_in",
        tracked(
          input,
          key,
          mode === "auto_switch_on_issue" && preference.pinnedBrowserId
            ? {
                state: "available",
                requestContinuation(decision) {
                  if (decision === "keep_page") {
                    mark(key);
                    return;
                  }
                  const { entryUrl, afterFailedSend } = decision;
                  request.entryUrl = entryUrl;
                  const press = sendAttempted.get(key);
                  if (afterFailedSend && typeof press === "symbol")
                    request.settledPress = press;
                },
              }
            : undefined,
        ),
      );
      if (sent(result)) mark(key);
      const maySwitch = () =>
        getPreference().mode === "auto_switch_on_issue" &&
        getPreference().pinnedBrowserId === selectedBrowser &&
        sendAttempted.get(key) === request.settledPress &&
        !options?.signal?.aborted &&
        bindingHost.get(key) === "built_in";
      if (
        mode !== "auto_switch_on_issue" ||
        !shouldAutoSwitchBlocker(result.blocker) ||
        // After a recorded failure the model may request a fresh browser
        // for a step that didn't render. A blank page isn't a server refusal.
        (request.settledPress &&
          result.blocker.code !== "browser_blocked" &&
          result.blocker.userActionKind !== "captcha") ||
        !maySwitch() ||
        result.state === "cancelled" ||
        result.state === "unsupported"
      )
        return result;
      const offline = (note = unavailable()) => {
        return {
          ...result,
          detail: result.detail + " " + note,
          blocker: result.blocker
            ? {
                ...result.blocker,
                detail: [result.blocker.detail, note].filter(Boolean).join(" "),
              }
            : null,
        };
      };
      const pin = await ensureOnline().catch(() => null);
      if (!maySwitch()) return result;
      if (!pin?.pinnedBrowserId) return offline();
      const browserId = pin.pinnedBrowserId;
      const reason = result.blocker.code;
      const current = () =>
        maySwitch() && online()?.pinnedBrowserId === browserId;
      // Keep the embedded form bound until the paired profile has actually
      // opened and attached its tab. Never restart preparation on a failed
      // switch or route a late send from the old page to the new browser.
      let switched = false;
      let switchedAt = "";
      try {
        const next = await scope.run(key, () =>
          companion.executeApplicationFlow(
            source,
            {
              ...input,
              startingUrl:
                request.entryUrl ??
                input.job.applicationUrl ??
                input.job.canonicalUrl,
              reopenFromAddress: true,
              async prepareApplicationForm(args) {
                if (!current()) throw new Error("Browser switch interrupted.");
                if (input.applicationPageBindingKey)
                  await builtIn.releaseApplicationPageBinding?.(source, key);
                if (!current()) throw new Error("Browser switch interrupted.");
                bindingHost.set(key, "companion");
                switched = true;
                switchedAt = new Date().toISOString();
                await onAutoSwitch?.({
                  applicationPageBindingKey: input.applicationPageBindingKey,
                  reason,
                  browserId,
                  browserName: pin.browserName,
                  profileLabel: pin.profileLabel,
                });
                args.signal?.throwIfAborted();
                return input.prepareApplicationForm({
                  ...args,
                  companion: { state: "active", previous: result },
                });
              },
            },
            options,
          ),
        );
        if (!switched)
          return next.state === "cancelled" ? next : offline(next.detail);
        return {
          ...ownedBy(next, browserId),
          checkpoints: [
            ...result.checkpoints,
            {
              id: `companion_switch_${key}`,
              at: switchedAt,
              label: "Opened in the paired browser",
              detail: result.detail,
              state: result.state,
              visualEvidence: [],
            },
            ...next.checkpoints.map((checkpoint) => ({
              ...checkpoint, id: "companion_" + checkpoint.id,
            })),
          ],
          modelUse: [...result.modelUse, ...next.modelUse],
          stepReceipts: [
            ...(result.stepReceipts ?? []),
            ...(next.stepReceipts ?? []),
          ],
          externalWrites: [
            ...(result.externalWrites ?? []),
            ...(next.externalWrites ?? []),
          ],
        };
      } catch (error) {
        if (switched) throw error;
        if (!maySwitch()) return result;
        if (error instanceof Error && error.name === "CompanionRpcTimeout")
          return { ...offline(error.message), companionCommandTimeout: error.message };
        return offline(
          online()
            ? "Companion could not open the application. Try again in the selected browser profile."
            : unavailable(),
        );
      }
    },
    observeApplicationForm(source, options) {
      const owner = host(source, options?.pageBindingKey);
      if (!owner.observeApplicationForm)
        throw new Error("The application page cannot be observed.");
      return owner.observeApplicationForm(source, options);
    },
    executeExactlyOneFinalAction(source, input) {
      const key = keyOf(source, input.pageBindingKey);
      const owner = host(source, key);
      if (!owner.executeExactlyOneFinalAction)
        throw new Error("The application page cannot be pressed.");
      if (owner === builtIn) mark(key);
      return owner.executeExactlyOneFinalAction(source, input);
    },
    withApplicationPageExecution(source, key, operation, signal) {
      const owner = host(source, key);
      return scope.run(key, () =>
        owner.withApplicationPageExecution
          ? owner.withApplicationPageExecution(source, key, operation, signal)
          : operation(),
      );
    },
    async hasApplicationPageBinding(source, key) {
      return (
        (await host(source, key).hasApplicationPageBinding?.(source, key)) ??
        false
      );
    },
    hasSavedApplicationForm(source, key) {
      return host(source, key).hasSavedApplicationForm?.(source, key) ?? false;
    },
    async getApplicationPageState(source, key) {
      return (
        (await host(source, key).getApplicationPageState?.(source, key)) ?? {
          state: "needs_preparing",
          reason: "no_snapshot",
          resultId: key,
        }
      );
    },
    async reopenApplicationPage(source, key, progress) {
      return (
        (await host(source, key).reopenApplicationPage?.(
          source,
          key,
          progress,
        )) ?? { state: "needs_preparing", reason: "no_snapshot", resultId: key }
      );
    },
    async hibernateApplicationPageBinding(source, key, canDiscard) {
      return (
        (await host(source, key).hibernateApplicationPageBinding?.(
          source,
          key,
          canDiscard,
        )) ?? false
      );
    },
    forgetClosedApplicationPage(source, key) {
      const closed =
        host(source, key).forgetClosedApplicationPage?.(source, key) ?? false;
      if (closed) bindingHost.delete(key);
      return closed;
    },
    async focusApplicationPageBinding(source, key) {
      return (
        (await host(source, key).focusApplicationPageBinding?.(source, key)) ??
        false
      );
    },
    async focusRetainedApplicationPage(source, key) {
      return (
        (await host(source, key).focusRetainedApplicationPage?.(source, key)) ??
        false
      );
    },
    async readApplicationPageBinding(source, key) {
      const owner = host(source, key);
      if (!owner.readApplicationPageBinding)
        throw new Error("The application tab is no longer available.");
      return owner.readApplicationPageBinding(source, key);
    },
    async reloadApplicationPageBinding(source, key, url) {
      await host(source, key).reloadApplicationPageBinding?.(source, key, url);
    },
    async armApplicationFormAction(source, input) {
      await host(source, input.pageBindingKey).armApplicationFormAction?.(
        source,
        input,
      );
    },
    async closeApplicationFormAction(source, key) {
      await host(source, key).closeApplicationFormAction?.(source, key);
    },
    async handApplicationPageToPerson(source, key) {
      return host(source, key).handApplicationPageToPerson?.(source, key);
    },
    noteApplicationPageWithPerson(source, key) {
      host(source, key).noteApplicationPageWithPerson?.(source, key);
    },
    async persistNativePreparedForm(source, key, input) {
      await host(source, key).persistNativePreparedForm?.(source, key, input);
    },
    async readApplicationPageWithPerson(source, key, options) {
      return (
        (await host(source, key).readApplicationPageWithPerson?.(
          source,
          key,
          options,
        )) ?? null
      );
    },
    async releaseApplicationPageBinding(source, key) {
      const owner = host(source, key);
      await owner.releaseApplicationPageBinding?.(source, key);
      if (owner === host(source, key)) bindingHost.delete(key);
    },
    async transferApplicationPageBinding(source, previous, next) {
      const owner = hostOf(source, previous);
      const ok =
        (await hosts[owner].transferApplicationPageBinding?.(
          source,
          previous,
          next,
        )) ?? false;
      if (ok) move(previous, next, owner);
      return ok;
    },
    async adoptApplicationPageOwnership(source, previous, next) {
      const owner = hostOf(source, previous);
      const ok =
        (await hosts[owner].adoptApplicationPageOwnership?.(
          source,
          previous,
          next,
        )) ?? false;
      if (ok) move(previous, next, owner);
      return ok;
    },
    async renameApplicationPageBinding(source, previous, next) {
      const owner = hostOf(source, previous);
      await hosts[owner].renameApplicationPageBinding?.(source, previous, next);
      move(previous, next, owner);
    },
    applyPageMechanics(source) {
      const owner = host(source);
      if (!owner.applyPageMechanics)
        throw new Error("Application page is unavailable.");
      return owner.applyPageMechanics(source);
    },
    async installApplyPrepareOnlyGuard(source, input) {
      await host(source).installApplyPrepareOnlyGuard?.(source, input);
    },
  };
  return runtime;
}
