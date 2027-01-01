import type {
  CompanionBuildInfo,
  CompanionLaunchResult,
  CompanionStatus,
  ExternalBrowserPreference,
} from "@nestor/contracts";
import { CompanionAuth } from "../companion-auth";
import {
  launchBrowserProfile,
  type ProfileDescriptor,
} from "../companion-profiles";
import type { CompanionConnection} from "../companion-rpc";
import { type Params } from "../companion-rpc";
import type { CompanionOffer } from "../companion-offer";
import type { serveCompanion } from "../companion-server";
import type { CompanionStore } from "../companion-store";

const DEFAULT_ENSURE_TIMEOUT_MS = 12_000;

const DEFAULT_LAUNCH_COOLDOWN_MS = 5_000;

export type EventListener = (event: string, params: Params) => void;

interface EnsureAttempt {
  browserId: string;
  launchPromise: Promise<boolean>;
  waiters: number;
  failed: boolean;
}

export interface RelayOptions {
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
  copyText?: (text: string) => Promise<void>;
  /** Hands the open pairing to the extension; null when it closes. */
  placeOffer?: (offer: CompanionOffer | null) => void;
}

/** A fault in what listens to the browser is not a fault of the connection. */
export function heard(listener: () => void) {
  try {
    listener();
  } catch (error) {
    console.error(
      "[Companion] Couldn’t use a message from the browser.",
      error,
    );
  }
}

/** Everything CompanionRelay remembers while the app runs. */
export class RelayState {
  server: Awaited<ReturnType<typeof serveCompanion>> | null = null;
  reconnecting?: { browserId: string; until: number } | undefined;
  connections = new Map<string, CompanionConnection>();
  unsupportedMethods = new Map<string, Set<string>>();
  // Private media never enters Job Finder's browser-event fanout.
  meeting:
    | {
        connection: CompanionConnection;
        id: string;
        receive: (value: unknown) => void;
        end: () => void;
      }
    | undefined;

  handoffs = new WeakMap<
    CompanionConnection,
    Map<number, { url: string; page: Promise<number>; tabId?: number }>
  >();
  changes = new Set<(status: CompanionStatus) => void>();
  listeners = new Map<string, Set<EventListener>>();
  connectionWaiters = new Map<string, Set<() => void>>();
  ensureAttempts = new Map<string, EnsureAttempt>();
  launchCooldownUntil = new Map<string, number>();
  profiles = new Map<string, ProfileDescriptor>();
  readonly auth: CompanionAuth;
  notificationPending = false;
  readonly store: CompanionStore;
  readonly launch: typeof launchBrowserProfile;
  readonly launchCooldownMs: number;
  readonly ensureTimeoutMs: number;

  constructor(
    readonly options: RelayOptions,
    pairingChanged: () => void,
  ) {
    this.store = options.store;
    this.launch = options.launchProfile ?? launchBrowserProfile;
    this.launchCooldownMs =
      options.launchCooldownMs ?? DEFAULT_LAUNCH_COOLDOWN_MS;
    this.ensureTimeoutMs = options.ensureTimeoutMs ?? DEFAULT_ENSURE_TIMEOUT_MS;
    this.auth = new CompanionAuth(this.store, pairingChanged);
  }
}
