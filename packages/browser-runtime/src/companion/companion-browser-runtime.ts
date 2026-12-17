import { whileActive } from "./while-active";
import { setTimeout as delay } from "node:timers/promises";
import {
  ApplyExecutionResultSchema,
  DiscoveryPageReadError,
  type ApplyExecutionResult,
  type BrowserSessionState,
  type JobSource,
  type RawApplyPage,
} from "@nestor/contracts";
import type { BrowserSessionRuntime } from "../runtime-types";
import { isSameFormSiteOrigin } from "../page-press-facts";
import { personSubmissionObserverSource } from "../person-submission-observer";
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
  transport: CompanionTransport & {
    reportExtensionMethodUnsupported?(browserId: string, method: string): void;
  };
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
  statusTab?: number;
  timeouts: ApplyExecutionResult["checkpoints"];
  waitingStatus?: CompanionTabPageStatus | null;
  reopened?: boolean;
  person: boolean;
  working: boolean;
  personSends?: PersonSendWatch;
}

/**
 * The person's own press of a held form's send in their paired browser.
 *
 * When the companion extension supports `personSend.watch`, the semantic
 * observer runs in the extension's isolated world across all frames (and
 * newly committed post-takeover frames) and pushes the press timestamp
 * synchronously in capture phase before fast full-page POST navigations can
 * unload the document. As a backward-compatible fallback, the same observer
 * also runs in Nestor's CDP isolated world (including newly attached OOPIF
 * sessions) and is read only on same-site form writes. Neither path calls
 * `Runtime.enable` or polls while the person is idle.
 */
interface PersonSendWatch {
  tab: CompanionTab;
  off: () => void;
  /** The latest press seen during this hold, ISO time. */
  pressedAt: string | null;
  /** Origin reported with the press, used only if the tab address cannot be read. */
  pressedOrigin: string | null;
  /** The press already handed to the application service. */
  reported: string | null;
  reading: Promise<void> | null;
  again: boolean;
  /** Whether the extension push watch is currently armed on this tab. */
  extWatching: boolean;
  /** CDP sessions whose new documents already get the observer. */
  sessions: Set<string>;
}
/** Nestor's isolated world; the page's own scripts never share it. */
const PERSON_SEND_WORLD = "nestor_isolated";
/** A fresh guard per hold or document, so only a press from now counts. */
const PERSON_SEND_OBSERVER = `window.__nestorPrepareOnlyMutationGuardV1={finalActionAllowed:true};${personSubmissionObserverSource()}`;
const READ_PERSON_SEND = `function(){const at=window.__nestorPrepareOnlyMutationGuardV1?.sendPressedAt;return typeof at==="number"?at:null}`;
const FORM_REQUEST_TYPES = new Set(["XHR", "Fetch", "Document", "Other"]);

/** A request a form's send makes: a write to the sending document's own site. */
function isFormWrite(params: Record<string, unknown>): boolean {
  if (!FORM_REQUEST_TYPES.has(String(params.type))) return false;
  const request = params.request as { url?: unknown; method?: unknown } | undefined;
  const method = typeof request?.method === "string" ? request.method : "";
  if (!method || ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()))
    return false;
  const url = URL.parse(typeof request?.url === "string" ? request.url : "");
  const from = URL.parse(
    typeof params.documentURL === "string" ? params.documentURL : "",
  );
  if (!url || !["https:", "http:"].includes(url.protocol)) return false;
  // A form-post navigation has no earlier document of its own to compare.
  return params.type === "Document" || !from || isSameFormSiteOrigin(url, from.origin);
}

/** The latest press the observer recorded in any frame of the tab. */
async function readPersonSendPress(
  tab: CompanionTab,
): Promise<string | null> {
  let latest = 0;
  for (const world of await tab.refreshFrames()) {
    const at = await tab
      .call<number | null>(world, READ_PERSON_SEND)
      .catch(() => null);
    if (typeof at === "number" && at > latest) latest = at;
  }
  return latest ? new Date(latest).toISOString() : null;
}

/** Install the observer in every frame (or one newly attached OOPIF session) now and in each later document. */
async function installPersonSendObserver(
  watch: PersonSendWatch,
  onlySessionId?: string,
) {
  const worlds = await watch.tab.refreshFrames();
  const targetWorlds =
    onlySessionId === undefined
      ? worlds
      : worlds.filter((world) => world.sessionId === onlySessionId);
  const sessionIds =
    onlySessionId === undefined
      ? new Set(targetWorlds.map((world) => world.sessionId))
      : new Set<string | undefined>([onlySessionId]);
  for (const sessionId of sessionIds) {
    const id = sessionId ?? "";
    if (watch.sessions.has(id)) continue;
    watch.sessions.add(id);
    await watch.tab
      .send(
        "Page.addScriptToEvaluateOnNewDocument",
        { source: PERSON_SEND_OBSERVER, worldName: PERSON_SEND_WORLD },
        sessionId,
      )
      .catch(() => watch.sessions.delete(id));
  }
  await Promise.all(
    targetWorlds.map((world) =>
      watch.tab
        .call(world, `function(){${PERSON_SEND_OBSERVER}}`)
        .catch(() => undefined),
    ),
  );
}

function isUnknownExtensionMethodError(error: unknown): boolean {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === "unknown_method"
  )
    return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\bunknown method\b/iu.test(message);
}

/** What the application service needs when the page itself cannot be read. */
function pressedPage(url: string, pressedAt: string): RawApplyPage {
  return {
    url,
    title: null,
    bodyText: "",
    headings: [],
    controls: [],
    actions: [],
    links: [],
    clickables: [],
    openedTabs: [],
    validationErrors: [],
    stepLabel: null,
    loading: true,
    sendPressedAt: pressedAt,
  };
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
    if (binding.controller.signal.aborted) return Promise.resolve();
    const tab = binding.page.active;
    binding.waitingStatus = value?.state === "waiting" ? value : null;
    if (binding.statusTab !== tab.id) {
      const previous = binding.statusTab;
      binding.unsubscribe();
      binding.statusTab = tab.id;
      binding.unsubscribe = transport.onPageContinue(binding.browserId, tab.id, () => {
        if (binding.waitingStatus && !binding.working && !binding.controller.signal.aborted)
          void Promise.resolve(onPageContinue?.(binding.key)).catch(() => undefined);
      });
      if (previous !== undefined)
        await transport.setPageStatus(binding.browserId, previous, null).catch(() => undefined);
    }
    // Waiting and cleanup use the extension directly. A stalled debugger
    // must not keep the person from seeing the handoff or using Continue.
    if (tab !== binding.page.primary)
      void binding.page.primary.setFocusEmulated(false);
    if (value?.state === "running") await tab.setFocusEmulated(true);
    else void tab.setFocusEmulated(false);
    if (binding.controller.signal.aborted || tab !== binding.page.active) return;
    await transport.setPageStatus(binding.browserId, tab.id, value);
  };
  const release = async (key: string, close = true) => {
    const binding = bindings.get(key);
    if (!binding) return;
    bindings.delete(key);
    if (!binding.page.issued.size) issuedByKey.delete(key);
    binding.unsubscribe();
    binding.personSends?.off();
    binding.controller.abort();
    await binding.page.dispose(close);
  };
  const readPersonSend = (watch: PersonSendWatch) => {
    if (watch.reading) {
      watch.again = true;
      return;
    }
    watch.reading = readPersonSendPress(watch.tab)
      .then((at) => {
        if (at && watch.pressedAt === null) watch.pressedAt = at;
      })
      .catch(() => undefined)
      .finally(() => {
        watch.reading = null;
        if (watch.again) {
          watch.again = false;
          if (watch.pressedAt === null) readPersonSend(watch);
        }
      });
  };
  const stopPersonSendWatch = (binding: Binding) => {
    const watch = binding.personSends;
    if (!watch?.extWatching) return;
    watch.extWatching = false;
    void transport
      .watchPersonSend?.(binding.browserId, watch.tab.id, false)
      .catch(() => undefined);
  };
  /** Start (or restart) watching for the person's own send on a held page. */
  const watchPersonSends = (
    binding: Binding,
    alreadyExclusive = false,
  ): Promise<void> => {
    if (binding.controller.signal.aborted) return Promise.resolve();
    const tab = binding.page.active;
    let watch = binding.personSends;
    if (!watch || watch.tab !== tab) {
      watch?.off();
      const next: PersonSendWatch = {
        tab,
        off: () => undefined,
        pressedAt: null,
        pressedOrigin: null,
        reported: null,
        reading: null,
        again: false,
        extWatching: false,
        sessions: new Set(),
      };
      const offCdp = transport.onCdpEvent(binding.browserId, tab.id, (event) => {
        if (event.tabId !== tab.id) return;
        if (event.method === "Target.detachedFromTarget") {
          const detachedSession =
            typeof event.params.sessionId === "string"
              ? event.params.sessionId
              : "";
          if (detachedSession) next.sessions.delete(detachedSession);
          return;
        }
        if (event.method === "Target.attachedToTarget") {
          const info = event.params.targetInfo as { type?: unknown } | undefined;
          const attachedSession =
            typeof event.params.sessionId === "string"
              ? event.params.sessionId
              : "";
          if (
            info?.type === "iframe" &&
            attachedSession &&
            binding.person &&
            !binding.working &&
            next.pressedAt === null &&
            !next.sessions.has(attachedSession)
          ) {
            void exclusive(binding.key, async () => {
              if (
                !binding.person ||
                binding.working ||
                binding.personSends !== next ||
                next.pressedAt !== null ||
                next.sessions.has(attachedSession)
              )
                return;
              await installPersonSendObserver(next, attachedSession);
            }).catch(() => undefined);
          }
          return;
        }
        if (
          event.method !== "Network.requestWillBeSent" ||
          !binding.person ||
          binding.working ||
          next.pressedAt !== null ||
          !isFormWrite(event.params)
        )
          return;
        readPersonSend(next);
      });
      const offExt =
        transport.onPersonSendPressed?.(binding.browserId, tab.id, (event) => {
          if (
            event.tabId !== tab.id ||
            !binding.person ||
            binding.working ||
            next.pressedAt !== null
          )
            return;
          next.pressedAt = new Date(event.pressedAt).toISOString();
          next.pressedOrigin =
            event.origin && /^https?:\/\//iu.test(event.origin)
              ? event.origin
              : null;
        }) ?? (() => undefined);
      next.off = () => {
        offCdp();
        offExt();
        if (next.extWatching) {
          next.extWatching = false;
          void transport
            .watchPersonSend?.(binding.browserId, tab.id, false)
            .catch(() => undefined);
        }
      };
      binding.personSends = watch = next;
    }
    // A new hold: only a press from now on is the person's. Installing waits
    // for any run on this page to finish, never interleaving its reads.
    watch.pressedAt = null;
    watch.pressedOrigin = null;
    watch.reported = null;
    const installing = watch;
    installing.extWatching = false;
    let extWatch: Promise<void> = Promise.resolve();
    if (transport.watchPersonSend) {
      extWatch = transport
        .watchPersonSend(binding.browserId, tab.id, true)
        .then(
          () => {
            if (
              binding.person &&
              !binding.working &&
              !binding.controller.signal.aborted &&
              binding.personSends === installing
            ) {
              installing.extWatching = true;
              return;
            }
            installing.extWatching = false;
            void transport
              .watchPersonSend?.(binding.browserId, tab.id, false)
              .catch(() => undefined);
          },
          (error: unknown) => {
            installing.extWatching = false;
            const detail =
              error instanceof Error ? error.message : String(error);
            console.warn(
              `[CompanionBrowserRuntime] Failed to arm personSend.watch on browser ${binding.browserId} tab ${tab.id}: ${detail}`,
            );
            if (isUnknownExtensionMethodError(error)) {
              transport.reportExtensionMethodUnsupported?.(
                binding.browserId,
                "personSend.watch",
              );
            }
          },
        );
    }
    const cdpInstall = alreadyExclusive
      ? installPersonSendObserver(installing).catch(() => undefined)
      : exclusive(binding.key, () =>
          installPersonSendObserver(installing),
        ).catch(() => undefined);
    return Promise.all([extWatch, cdpInstall]).then(() => undefined);
  };
  /** The person holds this page now; their own send on it is watched. */
  const holdForPerson = (
    binding: Binding,
    alreadyExclusive = false,
  ): Promise<void> => {
    const was = binding.person;
    binding.person = true;
    if (
      !was ||
      !binding.personSends ||
      binding.personSends.tab !== binding.page.active
    ) {
      return watchPersonSends(binding, alreadyExclusive);
    }
    return Promise.resolve();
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

  function withCommandHistory(binding: Binding, result: ApplyExecutionResult): ApplyExecutionResult {
    const timeouts = binding.timeouts.splice(0);
    const last = timeouts.at(-1);
    if (!last) return result;
    return {
      ...result,
      checkpoints: [...timeouts, ...result.checkpoints],
      ...(result.state === "failed" || result.state === "paused"
        ? {
            companionCommandTimeout: last.detail,
            // A site step is shown to the person. Keep command diagnostics
            // in its checkpoints, separate from the site's instructions.
            detail: result.state === "paused" || result.detail === last.detail
              ? result.detail : result.detail + " " + last.detail,
          }
        : {}),
    };
  }

  async function createBinding(
    key: string,
    browserId: string,
    url: string,
    controller: AbortController,
    signal: AbortSignal,
  ): Promise<Binding> {
    let binding: Binding | undefined;
    const creating = transport.createTab({
      browserId,
      url,
      keepOpen: true,
    });
    const { tabId } = await whileActive(signal, () => creating).catch(
      (error) => {
        void creating
          .then(({ tabId }) => transport.closeTab(browserId, tabId))
          .catch(() => undefined);
        throw error;
      },
    );
    const onDetach = (event: CompanionTabDetachedEvent) => {
      const current = binding;
      // Forget the closed page before any abort listener can report a popup return.
      binding = undefined;
      controller.abort(event);
      if (current && bindings.get(current.key) === current) {
        bindings.delete(current.key);
        current.unsubscribe();
        current.personSends?.off();
        void current.page.dispose(false).catch(() => undefined);
      }
    };
    const issued = issuedByKey.get(key) ?? new Set<string>();
    issuedByKey.set(key, issued);
    const timeouts: ApplyExecutionResult["checkpoints"] = [];
    const page = await createCompanionCdpPage({
      issued,
      onCommandTimeout(detail) {
        timeouts.push({
          id: `companion_timeout_${tabId}_${timeouts.length}`,
          at: new Date().toISOString(),
          state: "failed",
          label: "Browser command timed out",
          detail,
          visualEvidence: [],
        });
      },
      transport,
      browserId,
      tabId,
      signal,
      onDetach,
      onReturnToOpener() {
        if (binding?.waitingStatus)
          void status(binding, binding.waitingStatus).catch(() => undefined);
        if (binding?.person && !binding.working)
          void holdForPerson(binding).catch(() => undefined);
      },
    });
    binding = {
      page,
      browserId,
      key,
      controller,
      person: false,
      timeouts,
      working: false,
      unsubscribe: () => undefined,
    };
    bindings.set(key, binding);
    return binding;
  }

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
    isReopenedAccessPage: (_source, key) => !!bindings.get(key)?.reopened,
    openApplicationHandoff(source, key, input) {
      return exclusive(key, async () => {
        const pin = await ensurePinnedConnected();
        if (!pin.connected || !pin.pinnedBrowserId) throw new Error(offlineDetail(pin));
        if (input.companionBrowserId && input.companionBrowserId !== pin.pinnedBrowserId)
          throw new Error("Select the browser profile that holds this application, then try again.");
        if (bindings.has(key)) return focus(source, key);
        const controller = new AbortController();
        const binding = await createBinding(
          key, pin.pinnedBrowserId, input.url, controller, controller.signal,
        );
        binding.reopened = true;
        await holdForPerson(binding, true);
        await status(binding, {
          state: "waiting",
          label: "Complete this step",
          detail: input.detail,
          actionLabel: "Continue",
        }).catch(() => undefined);
        return focus(source, key);
      });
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
        let preparing = !!binding;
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
            binding = await createBinding(key, browserId, url, controller, signal);
          }
          const current = binding;
          current.reopened = false;
          current.working = true;
          current.person = false;
          stopPersonSendWatch(current);
          const page = current.page;
          page.setSignal(signal);
          const prepared = await whileActive(signal, async () => {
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
            preparing = true;
            return input.prepareApplicationForm({
              session: page.session,
              companion: { state: "active" },
              currentUrl,
              startedAt,
              signal,
            });
          });
          signal.throwIfAborted();
          current.working = false;
          page.setSignal(controller.signal);
          const result = withCommandHistory(current, prepared);
          try {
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
              if (result.state === "paused") await holdForPerson(current, true);
              else {
                current.person = false;
                stopPersonSendWatch(current);
              }
              await page
                .closeAuxiliaryTabs(current.person || result.companionCommandTimeout
                  ? String(page.active.id)
                  : undefined)
                .catch(() => undefined);
              await status(
                current,
                (result.state === "paused" && result.blocker?.code !== "missing_candidate_answer") ||
                  current.page.sendAttempted
                  ? {
                      state: "waiting",
                      label: result.summary,
                      detail: result.blocker?.detail || result.detail,
                      actionLabel: "Continue",
                    }
                  : null,
              );
            }
          } catch {
            // Post-run tab cleanup or status updates must never replace a
            // completed application result or report cleanup as a failed send.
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
          ) {
            // A transport failure can precede the detach event. Do not leave
            // an unusable tab registered or close a tab the person may own.
            if (
              binding &&
              bindings.get(binding.key) === binding &&
              latest.pinnedBrowserId === browserId
            )
              await release(binding.key, false);
            return paused(offlineDetail(pin));
          }
          const aborted = signal.aborted;
          if (
            !aborted && preparing && binding &&
            error instanceof Error && error.name === "CompanionRpcTimeout"
          ) {
            // A command can time out on one tab while the relay still pings.
            // Preserve the binding and the consumed calls for an explicit retry.
            await status(binding, null).catch(() => undefined);
            return withCommandHistory(binding, {
              ...paused(error.message),
              state: "failed",
              summary: "Browser command timed out",
              companionCommandTimeout: error.message,
            });
          }
          if (binding && !binding.page.sendAttempted)
            await release(binding.key).catch(() => undefined);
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
      return holdForPerson(requireBinding(input.pageBindingKey));
    },
    closeApplicationFormAction(_source, key) {
      const binding = bindings.get(key);
      if (binding) {
        binding.person = false;
        stopPersonSendWatch(binding);
      }
      return Promise.resolve();
    },
    handApplicationPageToPerson(_source, key) {
      // The explicit Open path already focused this tab. Background
      // preparations can also yield ownership without selecting it.
      return holdForPerson(requireBinding(key));
    },
    noteApplicationPageWithPerson(_source, key) {
      void holdForPerson(requireBinding(key));
    },
    async readApplicationPageWithPerson(_source, key, options) {
      const binding = bindings.get(key);
      if (!binding?.person || binding.working) return null;
      if (!options?.onlyIfSendPressed) return requireBinding(key).page.readPage();
      // Only a press the observer recorded during this hold counts, and it is
      // handed over once: an idle page or an already reported press costs no
      // relay call, however often Job Finder asks.
      const watch = binding.personSends;
      const pressedAt = watch?.pressedAt;
      if (!watch || !pressedAt || pressedAt === watch.reported) return null;
      watch.reported = pressedAt;
      const page = await binding.page.readPage().catch(() => null);
      const url =
        page?.url ?? (binding.page.active.url || watch.pressedOrigin || null);
      if (!url) return null;
      return page
        ? { ...page, sendPressedAt: pressedAt }
        : pressedPage(url, pressedAt);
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
        try {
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
        } catch {
          // Post-send cleanup or status updates must never replace the
          // recorded send outcome or report cleanup as a failed send.
        }
      }
      return result;
    },
  };
}
