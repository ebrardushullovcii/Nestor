import { randomUUID } from "node:crypto";
import {
  CompanionPairedBrowserSchema,
  ExternalBrowserFamilySchema,
  NESTOR_COMPANION_PROTOCOL_VERSION as protocolVersion,
  type CompanionPairedBrowser,
  type CompanionPairingSession,
  type DetectedExternalBrowserProfile,
} from "@nestor/contracts";
import {
  deriveCodeMaterial,
  generatePairingCode,
  pairingChallenge,
  proofMatches,
  tokenChallenge,
} from "./companion-crypto";
import type { CompanionOffer } from "./companion-offer";
import type { CompanionStore } from "./companion-store";

type Message = Record<string, unknown>;
type ErrorCode = "unpaired" | "invalid_code" | "incompatible" | "rate_limited";
export interface Grant {
  browser: CompanionPairedBrowser;
  token: string;
  wrappedToken?: string;
}
export interface Challenge {
  message: Message;
  finish: (message: Message) => Grant | ErrorCode;
  abandon?: () => void;
}

function label(input: unknown) {
  return typeof input === "string" ? input.trim().slice(0, 160) || null : null;
}
function parseExtensionBuildId(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim().slice(0, 64);
  return trimmed || null;
}
function parseCapabilities(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  for (const entry of input) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim().slice(0, 80);
    if (trimmed) seen.add(trimmed);
    if (seen.size >= 32) break;
  }
  return [...seen];
}
export function identity(message: Message) {
  const family = ExternalBrowserFamilySchema.safeParse(message.browserFamily);
  return {
    name: label(message.browserName),
    browserFamily: family.success ? family.data : null,
    profileLabel: label(message.profileLabel),
  };
}

interface Pending {
  session: CompanionPairingSession;
  material: string;
  profile: DetectedExternalBrowserProfile | null;
  outstanding: number;
  failures: number;
}

export class CompanionAuth {
  private generation = 0;
  private timer?: NodeJS.Timeout;
  private pending: Pending | null = null;
  constructor(
    private store: CompanionStore,
    private changed: () => void,
  ) {}

  get pairing() {
    return this.pending?.session ?? null;
  }

  /** The open pairing as the extension reads it from its folder. */
  get offer(): CompanionOffer | null {
    if (!this.pending) return null;
    const { session, profile } = this.pending;
    return {
      code: session.code,
      ...(profile ? { browserFamily: profile.family } : {}),
    };
  }

  async start(profile: DetectedExternalBrowserProfile | null) {
    this.cancel();
    const generation = this.generation;
    const code = generatePairingCode();
    const material = await deriveCodeMaterial(code);
    if (generation !== this.generation) return;
    const ttl = 5 * 60_000;
    this.pending = {
      session: {
        code,
        expiresAt: new Date(Date.now() + ttl).toISOString(),
        targetProfileKey: profile?.key ?? null,
        targetProfileLabel: profile?.profileLabel ?? null,
      },
      material,
      profile,
      outstanding: 0,
      failures: 0,
    };
    this.timer = setTimeout(() => this.cancel(), ttl);
    this.timer.unref();
    this.changed();
  }
  cancel() {
    this.generation++;
    clearTimeout(this.timer);
    if (!this.pending) return;
    this.pending = null;
    this.changed();
  }
  begin(message: Message, endpoint: string): Challenge | ErrorCode {
    if (
      message.type !== "hello" ||
      message.protocolVersion !== protocolVersion ||
      typeof message.extensionVersion !== "string"
    )
      return "incompatible";
    const auth = message.auth as Message | undefined;
    const info = identity(message);
    if (
      !auth ||
      typeof auth.extensionNonce !== "string" ||
      !/^[\w-]{1,256}$/.test(auth.extensionNonce) ||
      !info.name
    )
      return "incompatible";
    const seen = {
      extensionVersion: message.extensionVersion.slice(0, 40),
      extensionBuildId: parseExtensionBuildId(message.extensionBuildId),
      capabilities: parseCapabilities(message.capabilities),
      lastSeenAt: new Date().toISOString(),
      protocolCompatible: true,
    };
    if (auth.mode === "token" && typeof auth.browserId === "string") {
      const record = this.store.get(auth.browserId);
      if (!record) return "unpaired";
      const proof = tokenChallenge(record.token, endpoint, auth.extensionNonce);
      return {
        message: proof.message,
        finish: (response) => {
          if (
            response.type !== "auth" ||
            response.mode !== "token" ||
            !proofMatches(proof.expected, response.extensionProof) ||
            this.store.get(record.browser.id)?.token !== record.token
          )
            return "unpaired";
          return {
            browser: { ...record.browser, ...seen },
            token: record.token,
          };
        },
      };
    }
    const pending = this.pending;
    if (
      auth.mode !== "pair" ||
      typeof auth.extensionKey !== "string" ||
      !pending
    )
      return "invalid_code";
    if (pending.outstanding + pending.failures >= 5) return "rate_limited";
    const proof = pairingChallenge(
      pending.material,
      endpoint,
      auth.extensionNonce,
      auth.extensionKey,
    );
    // A wrong code is visible to the extension as soon as we send our proof.
    // Count a dropped challenge, and reserve slots across parallel sockets.
    pending.outstanding++;
    let used = false;
    const abandon = () => {
      if (used || pending !== this.pending) return;
      used = true;
      pending.outstanding--;
      if (++pending.failures >= 5) this.cancel();
    };
    return {
      message: proof.message,
      abandon,
      finish: (response) => {
        if (
          used ||
          pending !== this.pending ||
          Date.parse(pending.session.expiresAt) <= Date.now()
        )
          return "invalid_code";
        if (
          response.type !== "auth" ||
          response.mode !== "pair" ||
          !proofMatches(proof.expected, response.extensionProof)
        ) {
          abandon();
          return pending.failures >= 5 ? "rate_limited" : "invalid_code";
        }
        used = true;
        this.cancel();
        const profile = pending.profile;
        const browser = CompanionPairedBrowserSchema.parse({
          id: randomUUID(),
          name: profile?.browserLabel || info.name,
          browserFamily: profile?.family ?? info.browserFamily,
          profileDirectory: profile?.profileDirectory ?? null,
          profileLabel: profile?.profileLabel ?? info.profileLabel,
          pairedAt: seen.lastSeenAt,
          connected: false,
          activeTabCount: 0,
          ...seen,
        });
        return { browser, ...proof.issueToken() };
      },
    };
  }
}
