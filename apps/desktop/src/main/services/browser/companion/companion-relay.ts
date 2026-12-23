import type { CompanionPinnedState } from "@nestor/browser-runtime";
import {
  NESTOR_COMPANION_PROTOCOL_VERSION as protocolVersion,
  type CompanionBuildInfo,
  type LiveTabCommand,
  type CompanionLaunchProfileInput,
  type CompanionLaunchResult,
  type CompanionPairedBrowser,
  type CompanionStatus,
  type CompanionTestConnectionResult,
  type ExternalBrowserFamily,
  type ExternalBrowserPreference,
} from "@nestor/contracts";
import type { WebSocket } from "ws";
import { CompanionAuth, identity, type Challenge } from "./companion-auth";
import {
  evaluateCompanionBrowserUpdate,
  isUnknownCompanionMethodError,
} from "./companion-build-info";
import {
  launchBrowserProfile,
  type ProfileDescriptor,
} from "./companion-profiles";
import { CompanionConnection, isObject, type Params } from "./companion-rpc";
import type { CompanionOffer } from "./companion-offer";
import { serveCompanion } from "./companion-server";
import type { CompanionStore } from "./companion-store";

const DEFAULT_ENSURE_TIMEOUT_MS = 12_000;
const DEFAULT_LAUNCH_COOLDOWN_MS = 5_000;
// A running extension can be between relay probes when Nestor starts. Allow
// one unopened-socket backoff (3 s + 25% jitter) and its 800 ms probe.
// This interval starts when the server binds, never when a job starts.
const STARTUP_RECONNECT_MS = 4_600;

type EventListener = (event: string, params: Params) => void;
interface EnsureAttempt {
  browserId: string;
  launchPromise: Promise<boolean>;
  waiters: number;
  failed: boolean;
}
interface RelayOptions {
  /** The person's own Nestor, which their browser extension looks for. */
  readonly personal?: boolean;
  store: CompanionStore;
  preference: () => ExternalBrowserPreference;
  savePreference: (preference: ExternalBrowserPreference) => void;
  profiles?: () => Promise<ProfileDescriptor[]>;
  launchProfile?: typeof launchBrowserProfile;
  launchCooldownMs?: number;
  ensureTimeoutMs?: number;
  extensionAvailable?: () => boolean;
  expectedBuildInfo?: () => CompanionBuildInfo | null;
  revealExtensionFolder?: () => CompanionLaunchResult;
  /** Hands the open pairing to the extension; null when it closes. */
  placeOffer?: (offer: CompanionOffer | null) => void;
}

/** A fault in what listens to the browser is not a fault of the connection. */
function heard(listener: () => void) {
  try {
    listener();
  } catch (error) {
    console.error(
      "[Companion] Couldn’t use a message from the browser.",
      error,
    );
  }
}

export class CompanionRelay {
  private server: Awaited<ReturnType<typeof serveCompanion>> | null = null;
  private reconnecting?: { browserId: string; until: number } | undefined;
  private connections = new Map<string, CompanionConnection>();
  private unsupportedMethods = new Map<string, Set<string>>();
  // Private media never enters Job Finder's browser-event fanout.
  private meeting:
    | {
        connection: CompanionConnection;
        id: string;
        receive: (value: unknown) => void;
        end: () => void;
      }
    | undefined;

  openMeeting(id: string, receive: (value: unknown) => void) {
    const { pinnedBrowserId, browserName } = this.getPinnedState();
    const connection = pinnedBrowserId && this.connections.get(pinnedBrowserId);
    if (!connection || this.meeting)
      throw new Error("Connect and pin your browser in Settings first.");
    const request = (command: LiveTabCommand) =>
      connection.request("meeting.control", { id, command }, 4000);
    const close = () => {
      if (this.meeting?.id !== id) return;
      this.meeting = undefined;
      if (this.connections.get(pinnedBrowserId) === connection)
        void request({ type: "stop" }).catch(() => undefined);
    };
    const tell = (value: unknown) => heard(() => receive(value));
    this.meeting = {
      id,
      connection,
      receive: tell,
      end: () => {
        close();
        // The whole line is gone, so the call opens a new one.
        tell(null);
      },
    };
    return {
      browserName,
      close,
      send: async (command: LiveTabCommand) => {
        if (this.meeting?.id !== id) throw new Error("Meeting ended.");
        await request(command);
      },
    };
  }

  private handoffs = new WeakMap<
    CompanionConnection,
    Map<number, { url: string; page: Promise<number>; tabId?: number }>
  >();
  private changes = new Set<(status: CompanionStatus) => void>();
  private listeners = new Map<string, Set<EventListener>>();
  private connectionWaiters = new Map<string, Set<() => void>>();
  private ensureAttempts = new Map<string, EnsureAttempt>();
  private launchCooldownUntil = new Map<string, number>();
  private profiles = new Map<string, ProfileDescriptor>();
  private readonly auth: CompanionAuth;
  private notificationPending = false;
  private readonly store: CompanionStore;
  private readonly launch: typeof launchBrowserProfile;
  private readonly launchCooldownMs: number;
  private readonly ensureTimeoutMs: number;

  constructor(private options: RelayOptions) {
    this.store = options.store;
    this.launch = options.launchProfile ?? launchBrowserProfile;
    this.launchCooldownMs =
      options.launchCooldownMs ?? DEFAULT_LAUNCH_COOLDOWN_MS;
    this.ensureTimeoutMs = options.ensureTimeoutMs ?? DEFAULT_ENSURE_TIMEOUT_MS;
    this.auth = new CompanionAuth(this.store, () => {
      options.placeOffer?.(this.auth.offer);
      this.notify();
    });
  }
  async start() {
    this.server = await serveCompanion(
      () => !!this.auth.pairing,
      (socket, endpoint) => this.accept(socket, endpoint),
      this.options.personal,
    );
    this.reconcilePinnedBrowser();
    const browserId = this.options.preference().pinnedBrowserId;
    this.reconnecting =
      browserId && this.store.get(browserId)
        ? { browserId, until: Date.now() + STARTUP_RECONNECT_MS }
        : undefined;
    return this;
  }
  async close() {
    const server = this.server;
    this.server = null;
    this.changes.clear();
    this.auth.cancel();
    for (const id of this.connections.keys()) this.disconnect(id);
    this.listeners.clear();
    this.unsupportedMethods.clear();
    this.ensureAttempts.clear();
    this.launchCooldownUntil.clear();
    this.notifyAllConnectionWaiters();
    await server?.close();
  }
  private disconnect(id: string) {
    const connection = this.connections.get(id);
    if (!connection) return;
    this.connections.delete(id);
    this.unsupportedMethods.delete(id);
    if (this.meeting?.connection === connection) this.meeting.end();
    connection.disconnect();
    this.emit(id, "browser.disconnected", {});
    this.notify();
  }

  private accept(socket: WebSocket, endpoint: string) {
    let challenge: Challenge | undefined;
    let id: string | undefined;
    let closed = false;
    const deadline = setTimeout(() => socket.terminate(), 15000);
    deadline.unref();
    function fail(code: string) {
      closed = true;
      socket.send(
        JSON.stringify({
          type: "error",
          code,
          message: {
            invalid_code: "Check the pairing code and try again.",
            rate_limited: "Too many attempts. Start pairing again.",
            unpaired: "Pair this browser with Nestor.",
            incompatible: "Check the Nestor Companion version.",
          }[code],
        }),
      );
      socket.close();
    }
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      clearTimeout(deadline);
      challenge?.abandon?.();
      if (id && this.connections.get(id)?.socket === socket)
        this.disconnect(id);
    });
    socket.on("message", (bytes, binary) => {
      if (closed || !this.server || socket.readyState !== socket.OPEN) return;
      try {
        if (binary || !Buffer.isBuffer(bytes) || (!id && bytes.length > 8192))
          return fail("incompatible");
        const message: unknown = JSON.parse(bytes.toString());
        if (!isObject(message)) return fail("incompatible");
        if (id) {
          const connection = this.connections.get(id);
          if (connection?.socket !== socket) return;
          if (message.type === "meeting") {
            if (
              this.meeting?.connection === connection &&
              message.id === this.meeting.id
            )
              this.meeting.receive(message.payload);
            return;
          }
          if (message.type === "rpc_result") connection.receive(message);
          if (
            message.type === "event" &&
            typeof message.event === "string" &&
            isObject(message.params)
          )
            this.emit(id, message.event, message.params);
          return;
        }
        if (!challenge) {
          const next = this.auth.begin(message, endpoint);
          if (typeof next === "string") return fail(next);
          challenge = next;
          socket.send(JSON.stringify(next.message));
          return;
        }
        const targetProfileKey = this.auth.pairing?.targetProfileKey ?? null;
        const grant = challenge.finish(message);
        if (typeof grant === "string") return fail(grant);
        challenge = undefined;
        const { token, wrappedToken } = grant;
        const targetProfile =
          wrappedToken && targetProfileKey
            ? (this.profiles.get(targetProfileKey)?.profile ?? null)
            : null;
        const browser: CompanionPairedBrowser = targetProfile
          ? {
              ...grant.browser,
              name: targetProfile.browserLabel,
              browserFamily: targetProfile.family,
              profileDirectory: targetProfile.profileDirectory,
              profileLabel: targetProfile.profileLabel,
            }
          : grant.browser;
        const currentPref = this.options.preference();
        const existingPinned = currentPref.pinnedBrowserId
          ? (this.store.get(currentPref.pinnedBrowserId)?.browser ?? null)
          : null;
        const firstPair = !!wrappedToken && !this.store.list().length;
        const samePinnedProfile = Boolean(
          existingPinned &&
            existingPinned.browserFamily &&
            browser.browserFamily &&
            existingPinned.browserFamily === browser.browserFamily &&
            existingPinned.profileDirectory &&
            browser.profileDirectory &&
            existingPinned.profileDirectory === browser.profileDirectory,
        );
        const shouldPin =
          Boolean(wrappedToken) &&
          (!existingPinned ||
            !this.connections.has(existingPinned.id) ||
            samePinnedProfile);
        this.store.save({ browser, token });
        if (wrappedToken && browser.browserFamily && browser.profileDirectory) {
          for (const prior of this.store.list()) {
            if (
              prior.id !== browser.id &&
              !this.connections.has(prior.id) &&
              prior.browserFamily === browser.browserFamily &&
              prior.profileDirectory === browser.profileDirectory
            ) {
              this.store.remove(prior.id);
              this.unsupportedMethods.delete(prior.id);
              this.launchCooldownUntil.delete(prior.id);
            }
          }
        }
        if (shouldPin) {
          try {
            this.savePin(browser, firstPair);
          } catch (error) {
            this.store.remove(browser.id);
            throw error;
          }
        }
        id = browser.id;
        this.disconnect(id);
        this.unsupportedMethods.delete(id);
        this.connections.set(id, new CompanionConnection(socket));
        if (this.reconnecting?.browserId === id) this.reconnecting = undefined;
        this.launchCooldownUntil.delete(id);
        clearTimeout(deadline);
        socket.send(
          JSON.stringify({
            type: "ready",
            browserId: id,
            browserName: browser.name,
            protocolVersion,
            wrappedToken,
          }),
        );
        this.notifyConnectionWaiters(id);
        this.notify();
      } catch {
        fail("incompatible");
      }
    });
  }

  private savePin(browser: CompanionPairedBrowser | null, first = false) {
    const current = this.options.preference();
    this.options.savePreference({
      mode:
        first && current.mode === "built_in_only"
          ? "auto_switch_on_issue"
          : current.mode,
      pinnedBrowserId: browser?.id ?? null,
      preferredFamily: browser?.browserFamily ?? null,
      preferredProfileDirectory: browser?.profileDirectory ?? null,
      preferredProfileLabel: browser?.profileLabel ?? null,
    });
  }
  /**
   * Heal an orphaned `pinnedBrowserId` (for example after moving a database
   * across machines or regenerating `browser-companion-store.json`) so runtime
   * actions and Settings never disagree over a UUID that no longer exists in
   * `CompanionStore`.
   */
  private reconcilePinnedBrowser(): void {
    const current = this.options.preference();
    if (!current.pinnedBrowserId) return;
    if (this.store.get(current.pinnedBrowserId)) return;
    const paired = this.store.list();
    let replacement: CompanionPairedBrowser | null = null;
    if (paired.length === 1) {
      replacement = paired[0] ?? null;
    } else if (
      paired.length > 1 &&
      current.preferredFamily &&
      current.preferredProfileDirectory
    ) {
      const matches = paired.filter(
        (b) =>
          b.browserFamily === current.preferredFamily &&
          b.profileDirectory === current.preferredProfileDirectory,
      );
      if (matches.length === 1) replacement = matches[0] ?? null;
    }
    try {
      if (replacement) {
        this.savePin(replacement);
      } else {
        this.options.savePreference({
          ...current,
          pinnedBrowserId: null,
        });
      }
      this.wakeStaleConnectionWaiters();
    } catch {
      /* Preference storage can be read-only during shutdown or tests. */
    }
  }
  pinBrowser(id: string | null) {
    const browser = id ? this.store.get(id)?.browser : null;
    if (browser === undefined)
      throw new Error("That browser is no longer paired.");
    if (id) this.launchCooldownUntil.delete(id);
    this.savePin(browser);
    this.wakeStaleConnectionWaiters();
    this.notify();
    return this.status();
  }
  unpairBrowser(id: string) {
    if (this.options.preference().pinnedBrowserId === id) this.savePin(null);
    this.store.remove(id);
    this.unsupportedMethods.delete(id);
    this.launchCooldownUntil.delete(id);
    this.connections.get(id)?.unpaired();
    this.disconnect(id);
    this.notifyConnectionWaiters(id);
    this.notify();
    return this.status();
  }
  getPinnedState(): CompanionPinnedState {
    const { pinnedBrowserId } = this.options.preference();
    const browser = pinnedBrowserId
      ? this.store.get(pinnedBrowserId)?.browser
      : null;
    return {
      pinnedBrowserId,
      browserName: browser?.name ?? null,
      profileLabel: browser?.profileLabel ?? null,
      connected: !!browser && this.connections.has(browser.id),
    };
  }
  async ensurePinnedConnected(options?: {
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<CompanionPinnedState> {
    const initial = this.getPinnedState();
    const browserId = initial.pinnedBrowserId;
    if (!browserId || initial.connected) return initial;
    if (!this.server || options?.signal?.aborted) return initial;

    const timeoutMs = Math.max(0, options?.timeoutMs ?? this.ensureTimeoutMs);
    const deadlineMs = Date.now() + timeoutMs;
    const reconnect = this.reconnecting;
    if (reconnect?.browserId === browserId && Date.now() < reconnect.until) {
      const server = this.server;
      await this.waitForPinnedBrowser(
        browserId,
        Math.min(reconnect.until, deadlineMs),
        options?.signal,
      );
      const pin = this.getPinnedState();
      if (
        this.server !== server ||
        pin.pinnedBrowserId !== browserId ||
        pin.connected ||
        options?.signal?.aborted ||
        Date.now() >= deadlineMs
      )
        return pin;
    }
    let attempt = this.ensureAttempts.get(browserId);
    if (!attempt) {
      const cooldownUntil = this.launchCooldownUntil.get(browserId) ?? 0;
      if (Date.now() < cooldownUntil) return this.getPinnedState();
      const target = this.resolveLaunchTarget(browserId);
      if (!target) return this.getPinnedState();
      attempt = {
        browserId,
        launchPromise: this.launchPinnedTarget(browserId, target),
        waiters: 0,
        failed: false,
      };
      this.ensureAttempts.set(browserId, attempt);
    }

    attempt.waiters += 1;
    try {
      const launched = await this.awaitLaunchOutcome(
        browserId,
        attempt.launchPromise,
        deadlineMs,
        options?.signal,
      );
      if (!launched) {
        if (!options?.signal?.aborted && !this.connections.has(browserId))
          attempt.failed = true;
        return this.getPinnedState();
      }
      await this.waitForPinnedBrowser(browserId, deadlineMs, options?.signal);
      const finalState = this.getPinnedState();
      if (
        !finalState.connected &&
        !options?.signal?.aborted &&
        this.server &&
        finalState.pinnedBrowserId === browserId
      )
        attempt.failed = true;
      return finalState;
    } finally {
      attempt.waiters -= 1;
      if (
        attempt.waiters === 0 &&
        this.ensureAttempts.get(browserId) === attempt
      ) {
        this.ensureAttempts.delete(browserId);
        if (attempt.failed && !this.connections.has(browserId))
          this.launchCooldownUntil.set(
            browserId,
            Date.now() + this.launchCooldownMs,
          );
      }
    }
  }
  reportExtensionMethodUnsupported(browserId: string, method: string) {
    if (!this.connections.has(browserId)) return;
    const trimmed = method.trim().slice(0, 80);
    if (!trimmed) return;
    const methods = this.unsupportedMethods.get(browserId) ?? new Set<string>();
    const had = methods.has(trimmed);
    methods.add(trimmed);
    this.unsupportedMethods.set(browserId, methods);
    if (!had) this.notify();
  }
  status(): CompanionStatus {
    const { pinnedBrowserId, connected } = this.getPinnedState();
    const expected = this.options.expectedBuildInfo?.() ?? null;
    return {
      relayRunning: !!this.server,
      relayPort: this.server?.port ?? null,
      extensionAvailable: this.options.extensionAvailable?.() ?? false,
      expectedExtensionBuildId: expected?.buildId ?? null,
      pairing: this.auth.pairing,
      detectedProfiles: Array.from(
        this.profiles.values(),
        ({ profile }) => profile,
      ),
      pinnedBrowserId,
      pinnedBrowserOnline: connected,
      pairedBrowsers: this.store.list().map((browser) => {
        const isConnected = this.connections.has(browser.id);
        const update = evaluateCompanionBrowserUpdate({
          browser,
          connected: isConnected,
          expected,
          unsupportedMethods: this.unsupportedMethods.get(browser.id),
        });
        return {
          ...browser,
          connected: isConnected,
          activeTabCount: this.connections.get(browser.id)?.tabs.size ?? 0,
          updateRequired: update.updateRequired,
          updateReason: update.updateReason,
        };
      }),
    };
  }
  private async refreshProfiles() {
    if (!this.options.profiles) return;
    const profiles = await this.options.profiles();
    this.profiles = new Map(profiles.map((item) => [item.profile.key, item]));
  }
  private resolveLaunchTarget(
    browserId: string,
  ): { family: ExternalBrowserFamily; profileDirectory: string } | null {
    const browser = this.store.get(browserId)?.browser;
    if (!browser || browser.id !== browserId) return null;
    if (browser.browserFamily && browser.profileDirectory) {
      return {
        family: browser.browserFamily,
        profileDirectory: browser.profileDirectory,
      };
    }
    const preference = this.options.preference();
    if (
      preference.pinnedBrowserId === browserId &&
      preference.preferredFamily &&
      preference.preferredProfileDirectory &&
      (!browser.browserFamily ||
        browser.browserFamily === preference.preferredFamily) &&
      (!browser.profileDirectory ||
        browser.profileDirectory === preference.preferredProfileDirectory)
    ) {
      return {
        family: preference.preferredFamily,
        profileDirectory: preference.preferredProfileDirectory,
      };
    }
    return null;
  }
  private findProfileDescriptor(
    target: { family: ExternalBrowserFamily; profileDirectory: string } | null,
  ): ProfileDescriptor | undefined {
    if (!target) return undefined;
    for (const descriptor of this.profiles.values()) {
      if (
        descriptor.profile.family === target.family &&
        descriptor.profile.profileDirectory === target.profileDirectory
      )
        return descriptor;
    }
    return undefined;
  }
  private async launchPinnedTarget(
    browserId: string,
    target: { family: ExternalBrowserFamily; profileDirectory: string },
  ): Promise<boolean> {
    try {
      let descriptor = this.findProfileDescriptor(target);
      if (!descriptor && this.options.profiles) {
        await this.refreshProfiles();
        descriptor = this.findProfileDescriptor(target);
      }
      if (!this.server) return false;
      if (this.getPinnedState().pinnedBrowserId !== browserId) return false;
      if (this.connections.has(browserId)) return true;
      if (!descriptor || !descriptor.executable) return false;
      const result = await this.launch(descriptor, { background: true });
      return result.launched;
    } catch {
      return false;
    }
  }
  private awaitLaunchOutcome(
    browserId: string,
    launchPromise: Promise<boolean>,
    deadlineMs: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (this.connections.has(browserId)) return Promise.resolve(true);
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0 || signal?.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const waiters =
        this.connectionWaiters.get(browserId) ?? new Set<() => void>();
      this.connectionWaiters.set(browserId, waiters);
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        waiters.delete(onWake);
        if (!waiters.size && this.connectionWaiters.get(browserId) === waiters)
          this.connectionWaiters.delete(browserId);
        resolve(value);
      };
      const onAbort = () => finish(false);
      const onWake = () => {
        if (
          !this.server ||
          this.getPinnedState().pinnedBrowserId !== browserId ||
          this.connections.has(browserId)
        )
          finish(this.connections.has(browserId));
      };
      const timer = setTimeout(() => finish(false), remainingMs);
      timer.unref();
      waiters.add(onWake);
      signal?.addEventListener("abort", onAbort, { once: true });
      void launchPromise.then(
        (ok) => finish(ok),
        () => finish(false),
      );
    });
  }
  private waitForPinnedBrowser(
    browserId: string,
    deadlineMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const done = () =>
      !this.server ||
      signal?.aborted ||
      this.getPinnedState().pinnedBrowserId !== browserId ||
      this.connections.has(browserId);
    if (done()) return Promise.resolve();
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiters =
        this.connectionWaiters.get(browserId) ?? new Set<() => void>();
      this.connectionWaiters.set(browserId, waiters);
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        waiters.delete(onWake);
        if (!waiters.size && this.connectionWaiters.get(browserId) === waiters)
          this.connectionWaiters.delete(browserId);
        resolve();
      };
      const onWake = () => {
        if (done()) finish();
      };
      const timer = setTimeout(finish, remainingMs);
      timer.unref();
      waiters.add(onWake);
      signal?.addEventListener("abort", finish, { once: true });
    });
  }
  private notifyConnectionWaiters(id: string) {
    const waiters = this.connectionWaiters.get(id);
    if (!waiters) return;
    for (const wake of [...waiters]) wake();
  }
  private wakeStaleConnectionWaiters() {
    const pinnedId = this.options.preference().pinnedBrowserId;
    for (const id of [...this.connectionWaiters.keys()]) {
      if (id !== pinnedId) this.notifyConnectionWaiters(id);
    }
  }
  private notifyAllConnectionWaiters() {
    for (const id of [...this.connectionWaiters.keys()])
      this.notifyConnectionWaiters(id);
  }
  async getStatus() {
    this.reconcilePinnedBrowser();
    await this.refreshProfiles();
    return this.status();
  }
  async startPairing(key?: string | null) {
    if (key && !this.profiles.has(key) && this.options.profiles)
      await this.refreshProfiles();
    const target = key ? this.profiles.get(key)?.profile : null;
    if (target === undefined)
      throw new Error("Refresh the available browser profiles.");
    await this.auth.start(target);
    return this.status();
  }
  cancelPairing() {
    this.auth.cancel();
    return this.status();
  }
  async launchProfile(
    input: CompanionLaunchProfileInput,
  ): Promise<CompanionLaunchResult> {
    if (!this.profiles.size) await this.refreshProfiles();
    const id = input.browserId ?? this.getPinnedState().pinnedBrowserId;
    const descriptor = input.profileKey
      ? this.profiles.get(input.profileKey)
      : this.findProfileDescriptor(id ? this.resolveLaunchTarget(id) : null);
    if (!descriptor)
      return {
        launched: false,
        detail: "Select an installed browser profile.",
      };
    return this.launch(descriptor, { ...input, background: false });
  }
  revealExtensionFolder(): Promise<CompanionLaunchResult> {
    return Promise.resolve(
      this.options.revealExtensionFolder?.() ?? {
        launched: false,
        detail: "The extension is unavailable.",
      },
    );
  }
  /** Open a personal handoff without attaching a debugger or replaying Apply. */
  async openPersonalHandoff(taskId: number, url: string): Promise<boolean> {
    this.reconcilePinnedBrowser();
    const { pinnedBrowserId, mode } = this.options.preference();
    if (!pinnedBrowserId || mode === "built_in_only") return false;
    const pin = await this.ensurePinnedConnected();
    const connection = this.connections.get(pinnedBrowserId);
    if (
      !connection ||
      !pin.connected ||
      pin.pinnedBrowserId !== pinnedBrowserId
    )
      throw new Error(
        "Reconnect your selected browser to open this application.",
      );
    let pages = this.handoffs.get(connection);
    if (!pages) {
      pages = new Map();
      this.handoffs.set(connection, pages);
    }
    let entry = pages.get(taskId);
    if (!entry || entry.url !== url) {
      const page = this.rpc(pinnedBrowserId, "tabs.create", {
        url,
        keepOpen: true,
        muted: false,
        personalHandoff: true,
        group: false,
        separateWindow: false,
      }).then(({ tabId }) => {
        if (typeof tabId !== "number")
          throw new Error("The browser did not return an application tab.");
        return tabId;
      });
      entry = { url, page };
      pages.set(taskId, entry);
    }
    try {
      const tabId = await entry.page;
      if (
        this.connections.get(pinnedBrowserId) !== connection ||
        !connection.tabs.has(tabId)
      )
        throw new Error("The browser tab closed. Open the application again.");
      entry.tabId = tabId;
      await this.rpc(pinnedBrowserId, "tabs.focus", { tabId });
      return true;
    } catch (error) {
      if (pages.get(taskId) === entry) pages.delete(taskId);
      throw error;
    }
  }
  async testConnection(
    browserId?: string | null,
  ): Promise<CompanionTestConnectionResult> {
    const id = browserId ?? this.getPinnedState().pinnedBrowserId;
    const conn = id ? this.connections.get(id) : null;
    if (!conn)
      return {
        ok: false,
        detail: "The selected browser is offline or unpaired.",
        latencyMs: null,
      };
    const start = performance.now();
    try {
      if ((await conn.request("ping", {}, 5000)).ok === true)
        return {
          ok: true,
          detail: "The browser is connected.",
          latencyMs: Math.round(performance.now() - start),
        };
    } catch {
      /* Do not forward extension errors to the renderer. */
    }
    return {
      ok: false,
      detail: "The browser did not respond to the connection test.",
      latencyMs: null,
    };
  }
  async rpc(id: string, method: string, params?: Params, timeoutMs?: number) {
    const conn = this.connections.get(id);
    if (!conn || id !== this.getPinnedState().pinnedBrowserId)
      throw new Error("The pinned browser is offline or has changed.");
    let result: Params;
    try {
      result = await conn.request(method, params, timeoutMs);
    } catch (error) {
      if (isUnknownCompanionMethodError(error)) {
        this.reportExtensionMethodUnsupported(id, method);
      }
      throw error;
    }
    if (method === "tabs.create" && typeof result.tabId === "number") {
      conn.tabs.add(result.tabId);
      this.notify();
    } else if (
      method === "tabs.remove" &&
      typeof params?.tabId === "number" &&
      conn.tabs.delete(params.tabId)
    ) {
      const pages = this.handoffs.get(conn);
      if (pages) {
        for (const [key, entry] of pages)
          if (entry.tabId === params.tabId) pages.delete(key);
      }
      this.notify();
    }
    return result;
  }
  onEvent(id: string, listener: EventListener) {
    const set = this.listeners.get(id) ?? new Set<EventListener>();
    this.listeners.set(id, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) this.listeners.delete(id);
    };
  }
  private emit(id: string, event: string, params: Params) {
    const connection = this.connections.get(id);
    const tabs = connection?.tabs;
    if (
      event === "tab.closed" &&
      typeof params.tabId === "number" &&
      connection?.tabs.delete(params.tabId)
    ) {
      const pages = this.handoffs.get(connection);
      if (pages) {
        for (const [key, entry] of pages)
          if (entry.tabId === params.tabId) pages.delete(key);
      }
      this.notify();
    }
    if (
      event === "tab.popup" &&
      typeof params.tabId === "number" &&
      typeof params.openerTabId === "number" &&
      tabs?.has(params.openerTabId)
    ) {
      tabs.add(params.tabId);
      this.notify();
    }
    if (event === "browser.identity") {
      const info = identity(params);
      const record = this.store.get(id);
      if (record && info.name) {
        const { browser, token } = record;
        this.store.save({
          token,
          browser: {
            ...browser,
            name: info.name,
            browserFamily: browser.browserFamily ?? info.browserFamily,
            profileLabel: browser.profileLabel ?? info.profileLabel,
          },
        });
        this.notify();
      }
    }
    for (const listener of this.listeners.get(id) ?? [])
      heard(() => listener(event, params));
  }
  onStatusChanged(listener: (status: CompanionStatus) => void) {
    this.changes.add(listener);
    return () => this.changes.delete(listener);
  }
  notify() {
    const pinned = this.options.preference().pinnedBrowserId;
    if (
      this.meeting &&
      (!pinned || this.connections.get(pinned) !== this.meeting.connection)
    )
      this.meeting.end();
    this.wakeStaleConnectionWaiters();
    // Consuming a code, saving the pin and installing the socket happen in
    // one turn. Settings must see them together to identify the new browser.
    if (!this.changes.size || this.notificationPending) return;
    this.notificationPending = true;
    queueMicrotask(() => {
      this.notificationPending = false;
      if (!this.changes.size) return;
      const status = this.status();
      for (const listener of this.changes) listener(status);
    });
  }
}
