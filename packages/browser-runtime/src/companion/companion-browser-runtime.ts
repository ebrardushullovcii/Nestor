import { whileActive } from "./while-active";
import { setTimeout as delay } from "node:timers/promises";
import {
  ApplyExecutionResultSchema,
  DiscoveryPageReadError,
  type ApplyExecutionResult,
  type BrowserSessionState,
  type JobSource,
} from "@nestor/contracts";
import type { BrowserSessionRuntime } from "../runtime-types";
import { visiblePageText } from "../visible-page-text";
import {
  createCompanionCdpPage,
  type CompanionCdpPage,
} from "./companion-cdp-page";
import {
  observeCompanionApplicationForm,
  executeCompanionExactlyOneFinalAction,
} from "./companion-submission-hands";
import { createDiscoveryTabs } from "./discovery-tabs";
import { CompanionTab } from "./companion-tab";
import { trackPopups } from "./companion-popups";
import type {
  CompanionTransport,
  CompanionPinnedState,
  CompanionTabDetachedEvent,
  CompanionTabPageStatus,
} from "./companion-transport";

export interface CompanionBrowserRuntimeOptions {
  transport: CompanionTransport;
  onPageContinue?: (pageBindingKey: string) => void | Promise<void>;
}
export interface CompanionBrowserRuntime extends BrowserSessionRuntime {
  getPinnedState(): CompanionPinnedState;
  ensurePinnedConnected?(options?: {
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<CompanionPinnedState>;
  close(): Promise<void>;
}
export function pinnedLabel(state: CompanionPinnedState) {
  return [
    state.browserName || state.pinnedBrowserId || "your selected browser",
    state.profileLabel,
  ]
    .filter(Boolean)
    .join(" · ");
}
export function offlineDetail(state: CompanionPinnedState) {
  return state.pinnedBrowserId
    ? `The pinned browser (${pinnedLabel(state)}) is closed or disconnected. Open that profile with Nestor Companion enabled, then try again.`
    : "Select a paired browser profile in Settings, then try again.";
}
export function paused(detail: string): ApplyExecutionResult {
  return ApplyExecutionResultSchema.parse({
    state: "paused",
    summary: "Application paused",
    detail,
    submittedAt: null,
    outcome: null,
    nextActionLabel: "Try again",
  });
}
function stopped(detail: string): ApplyExecutionResult {
  return {
    ...paused(detail),
    summary: detail,
    state: "cancelled",
    nextActionLabel: null,
  };
}
interface Binding {
  key: string;
  page: CompanionCdpPage;
  browserId: string;
  controller: AbortController;
  unsubscribe: () => void;
  person: boolean;
  working: boolean;
}
export function createCompanionBrowserRuntime({
  transport,
  onPageContinue,
}: CompanionBrowserRuntimeOptions): CompanionBrowserRuntime {
  const bindings = new Map<string, Binding>();
  const locks = new Map<string, Promise<void>>();
  const issuedByKey = new Map<string, Set<string>>();
  const getPinnedState = () => transport.getPinnedState();
  const ensurePinnedConnected = async (options?: {
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<CompanionPinnedState> => {
    const current = getPinnedState();
    if (current.connected && current.pinnedBrowserId) return current;
    if (
      !current.pinnedBrowserId ||
      !transport.ensurePinnedConnected ||
      options?.signal?.aborted
    )
      return current;
    return transport.ensurePinnedConnected(options);
  };
  const session = (source: JobSource): Promise<BrowserSessionState> => {
    const state = getPinnedState();
    const ready = state.connected && !!state.pinnedBrowserId;
    return Promise.resolve({
      source,
      driver: "chrome_profile_agent",
      label: pinnedLabel(state),
      status: ready ? "ready" : "blocked",
      detail: ready ? null : offlineDetail(state),
      lastCheckedAt: new Date().toISOString(),
    });
  };
  const requireBinding = (key?: string) => {
    const binding =
      key === undefined && bindings.size === 1
        ? bindings.values().next().value
        : bindings.get(key ?? "");
    if (!binding) throw new Error("This application page is no longer open.");
    binding.page.active.check();
    return binding;
  };
  const status = async (
    binding: Binding,
    value: CompanionTabPageStatus | null,
  ) => {
    if (binding.controller.signal.aborted) return;
    await binding.page.primary
      .setFocusEmulated(value?.state === "running")
      .catch(() => undefined);
    await transport.setPageStatus(
      binding.browserId,
      binding.page.primary.id,
      value,
    );
  };
  const release = async (key: string, close = true) => {
    const binding = bindings.get(key);
    if (!binding) return;
    bindings.delete(key);
    if (!binding.page.issued.size) issuedByKey.delete(key);
    binding.unsubscribe();
    binding.controller.abort();
    await binding.page.dispose(close);
  };
  const discovery = createDiscoveryTabs(transport, ensurePinnedConnected);
  const close = async () => {
    await discovery.close();
    await Promise.all([...bindings.keys()].map((key) => release(key)));
  };
  const move = (_source: JobSource, previous: string, next: string) => {
    const binding = bindings.get(previous);
    if (!binding || (previous !== next && bindings.has(next)))
      return Promise.resolve(false);
    bindings.delete(previous);
    binding.key = next;
    for (const id of issuedByKey.get(next) ?? []) binding.page.issued.add(id);
    issuedByKey.set(next, binding.page.issued);
    bindings.set(next, binding);
    return Promise.resolve(true);
  };
  const focus = async (_source: JobSource, key: string) => {
    if (!bindings.has(key)) return false;
    const binding = requireBinding(key);
    await transport.focusTab(binding.browserId, binding.page.active.id);
    return true;
  };
  const state = (_source: JobSource, key: string) =>
    Promise.resolve(
      bindings.has(key)
        ? { resultId: key, state: "open" as const, reason: null }
        : {
            resultId: key,
            state: "needs_preparing" as const,
            reason: "no_snapshot" as const,
          },
    );

  const exclusive = async <T>(
    key: string,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const previous = locks.get(key);
    let unlock!: () => void;
    const lock = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    locks.set(key, lock);
    try {
      await previous;
      return await operation();
    } finally {
      unlock();
      if (locks.get(key) === lock) locks.delete(key);
    }
  };

  return {
    getPinnedState,
    ensurePinnedConnected,
    discoveryTabs: discovery.tabs,
    runAgentDiscovery: discovery.run,
    close,
    getSessionState: session,
    async openSession(source, options) {
      const initial = getPinnedState();
      if (!initial.connected && initial.pinnedBrowserId)
        await ensurePinnedConnected();
      const state = await session(source);
      if (state.status === "ready" && options?.targetUrl) {
        const pin = getPinnedState();
        if (
          !pin.pinnedBrowserId ||
          !pin.connected ||
          pin.pinnedBrowserId !== initial.pinnedBrowserId
        )
          return {
            ...state,
            status: "blocked",
            detail: offlineDetail(initial),
          };
        const { tabId } = await transport.createTab({
          browserId: pin.pinnedBrowserId,
          url: options.targetUrl,
          keepOpen: true,
        });
        await transport.focusTab(pin.pinnedBrowserId, tabId);
      }
      return state;
    },
    async closeSession(source) {
      if (bindings.size || discovery.hasPages()) return session(source);
      await close();
      return { ...(await session(source)), status: "unknown" };
    },
    runDiscovery() {
      return Promise.reject(
        new Error("Discovery runs in Nestor’s built-in browser."),
      );
    },
    async readRenderedPage(url, options) {
      const address = new URL(url);
      if (
        !["http:", "https:"].includes(address.protocol) ||
        address.username ||
        address.password
      )
        throw new Error("Only website pages can be read.");
      options?.signal?.throwIfAborted();
      const initial = getPinnedState();
      let pin = initial;
      if (
        !pin.connected &&
        pin.pinnedBrowserId &&
        transport.ensurePinnedConnected
      ) {
        pin = await ensurePinnedConnected({ signal: options?.signal });
        options?.signal?.throwIfAborted();
      }
      const browserId = pin.pinnedBrowserId;
      if (!browserId || !pin.connected || browserId !== initial.pinnedBrowserId)
        throw new Error(
          offlineDetail(
            pin.pinnedBrowserId === initial.pinnedBrowserId ? pin : initial,
          ),
        );
      const controller = new AbortController();
      const signal = options?.signal
        ? AbortSignal.any([options.signal, controller.signal])
        : controller.signal;
      let tabId: number | null = null;
      let tab: CompanionTab | null = null;
      const popups = trackPopups(transport, browserId, (id) => id === tabId);
      try {
        const created = transport.createTab({ browserId, url });
        const createdTab = await whileActive(signal, () => created).catch(
          (error) => {
            void created
              .then(({ tabId: leakedId }) =>
                transport.closeTab(browserId, leakedId).catch(() => undefined),
              )
              .catch(() => undefined);
            throw error;
          },
        );
        tabId = createdTab.tabId;
        tab = new CompanionTab({
          transport,
          browserId,
          tabId,
          onDetach: (event) => {
            controller.abort(
              new Error(event.detail ?? "The browser tab was detached."),
            );
          },
        });
        tab.signal = signal;
        const activeTab = tab;
        return await whileActive(signal, async () => {
          await activeTab.attach();
          await activeTab.quiet();
          const readSnapshot = async () => {
            const worlds = await activeTab.refreshFrames();
            const main = worlds.find((world) => !world.parentId) ?? worlds[0];
            if (!main)
              throw new Error("The page frame is no longer available.");
            const page = await activeTab.call<{
              html: string;
              finalUrl: string;
              visibleText: string;
              readyState: string;
              httpStatus: number | null;
            }>(
              main,
              `function(){
                const nav = performance.getEntriesByType?.("navigation")?.[0];
                const responseStatus = nav && typeof nav.responseStatus === "number" && nav.responseStatus > 0 ? nav.responseStatus : null;
                return {
                  html: document.documentElement?.outerHTML ?? "",
                  finalUrl: location.href,
                  visibleText: document.body ? (${visiblePageText.toString()})(document.body, { linked: true }) : "",
                  readyState: document.readyState ?? "loading",
                  httpStatus: responseStatus,
                };
              }`,
            );
            const children = await Promise.all(
              worlds
                .filter((world) => world !== main)
                .map((world) =>
                  activeTab
                    .call<string>(
                      world,
                      `function(){return document.body ? (${visiblePageText.toString()})(document.body, { linked: true }) : ""}`,
                    )
                    .catch(() => ""),
                ),
            );
            return {
              html: page.html,
              finalUrl: page.finalUrl || main.url || url,
              visibleText: [page.visibleText, ...children]
                .filter(Boolean)
                .join("\n\n"),
              readyState: page.readyState,
              httpStatus: page.httpStatus,
            };
          };
          const assertStatus = (snapshot: {
            finalUrl: string;
            httpStatus: number | null;
          }) => {
            const httpStatus =
              activeTab.network.mainDocumentStatus ?? snapshot.httpStatus;
            if (httpStatus !== null && httpStatus >= 400)
              throw new DiscoveryPageReadError(httpStatus, snapshot.finalUrl);
            if (snapshot.finalUrl.startsWith("chrome-error://"))
              throw new Error("The page could not be loaded.");
          };
          const settled = (snapshot: {
            html: string;
            visibleText: string;
            readyState: string;
          }) => {
            if (snapshot.readyState !== "complete") return false;
            if (options?.ready) return options.ready(snapshot.html);
            return snapshot.visibleText.trim().length >= 80;
          };
          let snapshot = await readSnapshot();
          assertStatus(snapshot);
          if (!settled(snapshot)) {
            const deadline = Date.now() + 3_000;
            while (Date.now() < deadline && !signal.aborted) {
              await delay(200, undefined, { signal });
              activeTab.check();
              snapshot = await readSnapshot();
              assertStatus(snapshot);
              if (settled(snapshot)) break;
            }
          }
          return {
            html: snapshot.html,
            finalUrl: snapshot.finalUrl,
            visibleText: snapshot.visibleText,
          };
        });
      } finally {
        controller.abort();
        await popups.dispose(!tab?.isDetached);
        if (tab) await tab.dispose(true).catch(() => undefined);
        else if (tabId !== null)
          await transport.closeTab(browserId, tabId).catch(() => undefined);
      }
    },
    executeEasyApply() {
      const pin = getPinnedState();
      return Promise.resolve(
        paused(
          !pin.connected || !pin.pinnedBrowserId
            ? offlineDetail(pin)
            : "Start an application with the form preparation workflow.",
        ),
      );
    },
    async executeApplicationFlow(source, input, options) {
      const key = input.applicationPageBindingKey ?? source;
      const initial = getPinnedState();
      return exclusive(key, async () => {
        if (options?.signal?.aborted) return stopped("Application stopped.");
        let pin = getPinnedState();
        if (
          !pin.connected &&
          pin.pinnedBrowserId &&
          pin.pinnedBrowserId === initial.pinnedBrowserId &&
          transport.ensurePinnedConnected
        ) {
          pin = await transport.ensurePinnedConnected({
            signal: options?.signal,
          });
          if (options?.signal?.aborted) return stopped("Application stopped.");
        }
        const browserId = pin.pinnedBrowserId;
        if (
          !browserId ||
          !pin.connected ||
          browserId !== initial.pinnedBrowserId
        )
          return paused(
            offlineDetail(
              pin.pinnedBrowserId === initial.pinnedBrowserId ? pin : initial,
            ),
          );
        const startedAt = new Date().toISOString();
        let binding = bindings.get(key);
        if (binding && binding.browserId !== browserId)
          return paused(
            "Select the browser profile that holds this application, then try again.",
          );
        if (
          !binding &&
          input.startingUrl &&
          input.applicationPageBindingKey &&
          !input.reopenFromAddress
        )
          return paused(
            "The original application tab is no longer open. Reopen the application to continue.",
          );
        const controller = binding?.controller ?? new AbortController();
        const signal = options?.signal
          ? AbortSignal.any([options.signal, controller.signal])
          : controller.signal;
        try {
          if (!binding) {
            const url =
              input.startingUrl ??
              input.job.applicationUrl ??
              input.job.canonicalUrl;
            const { tabId } = await transport.createTab({
              browserId,
              url,
              keepOpen: true,
            });
            const onDetach = (event: CompanionTabDetachedEvent) => {
              const current = binding;
              controller.abort(event);
              if (current && bindings.get(current.key) === current) {
                bindings.delete(current.key);
                current.unsubscribe();
                void current.page.dispose(false).catch(() => undefined);
              }
            };
            const issued = issuedByKey.get(key) ?? new Set<string>();
            issuedByKey.set(key, issued);
            const page = await createCompanionCdpPage({
              issued,
              transport,
              browserId,
              tabId,
              signal,
              onDetach,
            });
            binding = {
              page,
              browserId,
              key,
              controller,
              person: false,
              working: false,

              unsubscribe: () => undefined,
            };
            bindings.set(key, binding);
            binding.unsubscribe = transport.onPageContinue(
              browserId,
              tabId,
              () => {
                if (binding && !binding.working && !controller.signal.aborted)
                  void Promise.resolve(onPageContinue?.(binding.key)).catch(
                    () => undefined,
                  );
              },
            );
          }
          const current = binding;
          current.working = true;
          current.person = false;
          const page = current.page;
          page.setSignal(signal);
          const result = await whileActive(signal, async () => {
            await status(current, {
              state: "running",
              label: input.activityLabel || "Working on your application",
            });
            await page.active.quiet();
            await input.prepareTaskLocalCredentials?.({
              session: page.session,
              signal,
            });
            const currentUrl = await page.active.currentUrl();
            signal.throwIfAborted();
            return input.prepareApplicationForm({
              session: page.session,
              currentUrl,
              startedAt,
              signal,
            });
          });
          signal.throwIfAborted();
          current.working = false;
          page.setSignal(controller.signal);
          if (
            result.state === "submitted" ||
            result.state === "cancelled" ||
            result.state === "unsupported" ||
            (result.state === "failed" &&
              !current.page.sendAttempted &&
              !input.shouldRetainFailedApplicationPage?.(result))
          ) {
            await release(current.key);
          } else {
            await page.closeAuxiliaryTabs();
            current.person = result.state === "paused";
            await status(
              current,
              result.state === "paused" || current.page.sendAttempted
                ? {
                    state: "waiting",
                    label: result.summary,
                    detail: result.detail,
                    actionLabel: result.nextActionLabel || "Continue",
                  }
                : null,
            );
          }
          return result;
        } catch (error) {
          const reason = (
            controller.signal.reason as CompanionTabDetachedEvent | undefined
          )?.reason;
          if (reason === "user_takeover" || reason === "debugger_bar_canceled")
            return stopped("You took over this application.");
          const latest = getPinnedState();
          if (
            reason === "browser_disconnected" ||
            !latest.connected ||
            latest.pinnedBrowserId !== browserId
          )
            return paused(offlineDetail(pin));
          const aborted = signal.aborted;
          if (binding && !binding.page.sendAttempted)
            await release(binding.key);
          else if (binding)
            await status(binding, {
              state: "waiting",
              label: "Check your application",
              detail: "Check the site for a receipt before sending again.",
            }).catch(() => undefined);
          if (aborted) return stopped("Application stopped.");
          throw error;
        } finally {
          if (binding) {
            binding.working = false;
            binding.page.setSignal(controller.signal);
          }
        }
      });
    },
    async withApplicationPageExecution(_source, key, operation, signal) {
      return exclusive(key, async () => {
        signal?.throwIfAborted();
        requireBinding(key);
        return operation();
      });
    },
    hasApplicationPageBinding: (_source, key) =>
      Promise.resolve(bindings.has(key)),
    getApplicationPageState: state,
    reopenApplicationPage: state,
    focusApplicationPageBinding: focus,
    focusRetainedApplicationPage: focus,
    readApplicationPageBinding: (_source, key) =>
      requireBinding(key).page.readPage(),
    async reloadApplicationPageBinding(_source, key, url) {
      const { page } = requireBinding(key);
      const result = await page.navigate(
        url ?? (await page.active.currentUrl()),
        { fresh: true },
      );
      if (!result.ok) throw new Error(result.error);
    },
    forgetClosedApplicationPage(_source, key) {
      if (!bindings.has(key)) return false;
      void release(key, false).catch(() => undefined);
      return true;
    },
    releaseApplicationPageBinding: (_source, key) => release(key),
    transferApplicationPageBinding: move,
    adoptApplicationPageOwnership: move,
    async renameApplicationPageBinding(source, previous, next) {
      if (!(await move(source, previous, next)))
        throw new Error("Application page could not be transferred.");
    },
    armApplicationFormAction(_source, input) {
      requireBinding(input.pageBindingKey).person = true;
      return Promise.resolve();
    },
    closeApplicationFormAction(_source, key) {
      const binding = bindings.get(key);
      if (binding) binding.person = false;
      return Promise.resolve();
    },
    async handApplicationPageToPerson(source, key) {
      requireBinding(key).person = true;
      await focus(source, key);
    },
    noteApplicationPageWithPerson(_source, key) {
      requireBinding(key).person = true;
    },
    async readApplicationPageWithPerson(_source, key) {
      return bindings.get(key)?.person
        ? requireBinding(key).page.readPage()
        : null;
    },
    applyPageMechanics: () => requireBinding().page.session,
    installApplyPrepareOnlyGuard: () => Promise.resolve(),
    observeApplicationForm(_source, options) {
      return observeCompanionApplicationForm(
        requireBinding(options?.pageBindingKey).page,
        options,
      );
    },
    async executeExactlyOneFinalAction(_source, input) {
      const binding = requireBinding(input.pageBindingKey);
      if (!binding.working)
        await status(binding, {
          state: "running",
          label: "Working on your application",
        });
      const result = await executeCompanionExactlyOneFinalAction(
        binding.page,
        input,
      );

      if (!binding.working) {
        if (result.outcome === "submitted") await release(binding.key);
        else
          await status(
            binding,
            result.outcome === "outcome_uncertain"
              ? {
                  state: "waiting",
                  label: "Check your application",
                  detail: "Check the site for a receipt before sending again.",
                }
              : null,
          );
      }
      return result;
    },
  };
}
