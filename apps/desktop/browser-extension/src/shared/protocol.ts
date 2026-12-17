// The Nestor Browser Companion wire protocol: the constants, message shapes and runtime decoders shared by the
// extension and Nestor's desktop relay. Every literal here is part of the contract with the relay and must stay
// byte-for-byte identical to packages/contracts/src/external-browser.ts and the relay's handshake.

declare const __NESTOR_COMPANION_BUILD_ID__: string | undefined

export const COMPANION_NAME = "nestor-companion"
export const PROTOCOL_VERSION = 1
export const PAIRING_CONTEXT = "nestor-browser-pairing-v1"
export const COMPANION_CAPABILITIES = ["personSend.watch"] as const
export const EXTENSION_ROUTE = "/extension"

/** Returns the build-time content hash injected by esbuild, or undefined when running unbundled in tests. */
export function currentExtensionBuildId(): string | undefined {
  return typeof __NESTOR_COMPANION_BUILD_ID__ === "string" && __NESTOR_COMPANION_BUILD_ID__.length > 0
    ? __NESTOR_COMPANION_BUILD_ID__
    : undefined
}
export const RELAY_HOST = "127.0.0.1"
export const PROBE_HEADER = "x-nestor-install"
export const PROBE_HEADER_VALUE = "probe"

/** Nestor's dedicated relay ports, in dial order. 19988 is never used, so other local browser relays stay untouched. */
export const RELAY_PORTS: readonly number[] = [19978, 19980, 19981, 19982, 19983, 19984, 19985, 19986, 19987]

export const BROWSER_FAMILIES = ["chrome", "edge", "brave", "helium", "arc", "vivaldi", "chromium"] as const
export type BrowserFamily = (typeof BROWSER_FAMILIES)[number]

export type JsonObject = Record<string, unknown>

export function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function isRelayPort(value: unknown): value is number {
  return typeof value === "number" && RELAY_PORTS.includes(value)
}

export function isBrowserFamily(value: unknown): value is BrowserFamily {
  return typeof value === "string" && (BROWSER_FAMILIES as readonly string[]).includes(value)
}

/** The relay link every proof is bound to: `127.0.0.1:<port>/extension`. */
export function endpointBinding(port: number): string {
  return `${RELAY_HOST}:${port}${EXTENSION_ROUTE}`
}

export function relayVersionUrl(port: number): string {
  return `http://${RELAY_HOST}:${port}/version`
}

export function relaySocketUrl(port: number): string {
  return `ws://${RELAY_HOST}:${port}${EXTENSION_ROUTE}`
}

// ---------------------------------------------------------------------------------------------------------------
// HTTP probe

export type VersionReply = {
  readonly name: typeof COMPANION_NAME
  readonly version: string
  readonly protocolVersion: number
  readonly installWaiting: boolean
}

/** A `/version` body that is Nestor's relay, or undefined for anything else listening on the port. */
export function decodeVersionReply(body: unknown): VersionReply | undefined {
  if (!isJsonObject(body)) return undefined
  if (body.name !== COMPANION_NAME) return undefined
  if (typeof body.version !== "string" || typeof body.protocolVersion !== "number") return undefined
  if (typeof body.installWaiting !== "boolean") return undefined
  return { name: COMPANION_NAME, version: body.version, protocolVersion: body.protocolVersion, installWaiting: body.installWaiting }
}

// ---------------------------------------------------------------------------------------------------------------
// Handshake

export type BrowserIdentity = {
  readonly browserName: string
  readonly browserFamily?: BrowserFamily
  readonly profileLabel?: string
}

export type HelloAuth =
  | { readonly mode: "token"; readonly browserId: string; readonly extensionNonce: string }
  | { readonly mode: "pair"; readonly extensionNonce: string; readonly extensionKey: string }

export type HelloMetadata = {
  readonly extensionBuildId?: string | undefined
  readonly capabilities?: readonly string[] | undefined
}

export type HelloMessage = {
  readonly type: "hello"
  readonly protocolVersion: typeof PROTOCOL_VERSION
  readonly extensionVersion: string
  readonly extensionBuildId?: string
  readonly capabilities?: readonly string[]
  readonly browserName: string
  readonly browserFamily?: BrowserFamily
  readonly profileLabel?: string
  readonly auth: HelloAuth
}

export function helloMessage(
  extensionVersion: string,
  identity: BrowserIdentity,
  auth: HelloAuth,
  metadata?: HelloMetadata,
): HelloMessage {
  const extensionBuildId = metadata?.extensionBuildId?.trim()
  const capabilities = metadata?.capabilities?.filter((entry) => entry.trim().length > 0)
  return {
    type: "hello",
    protocolVersion: PROTOCOL_VERSION,
    extensionVersion,
    ...(extensionBuildId ? { extensionBuildId } : {}),
    ...(capabilities && capabilities.length > 0 ? { capabilities: [...capabilities] } : {}),
    browserName: identity.browserName,
    ...(identity.browserFamily ? { browserFamily: identity.browserFamily } : {}),
    ...(identity.profileLabel ? { profileLabel: identity.profileLabel } : {}),
    auth,
  }
}

export type TokenChallenge = { readonly type: "challenge"; readonly mode: "token"; readonly relayNonce: string; readonly relayProof: string }
export type PairChallenge = {
  readonly type: "challenge"
  readonly mode: "pair"
  readonly relayNonce: string
  readonly relayKey: string
  readonly relayProof: string
}
export type ChallengeMessage = TokenChallenge | PairChallenge

export const RELAY_ERROR_CODES = ["unpaired", "invalid_code", "incompatible", "rate_limited"] as const
export type RelayErrorCode = (typeof RELAY_ERROR_CODES)[number]
export type RelayErrorMessage = { readonly type: "error"; readonly code: RelayErrorCode; readonly message: string }

export type AuthMessage = { readonly type: "auth"; readonly mode: "token" | "pair"; readonly extensionProof: string }

export type ReadyMessage = {
  readonly type: "ready"
  readonly browserId: string
  readonly browserName: string
  readonly protocolVersion: number
  readonly wrappedToken?: string
}

/** base64url of 32 random bytes is 43 characters; accept the range a relay may reasonably use. */
const NONCE = /^[A-Za-z0-9_-]{22,128}$/
/** base64url of a 32-byte HMAC. */
const PROOF = /^[A-Za-z0-9_-]{43}$/
/** base64url of a 65-byte uncompressed P-256 point. */
const P256_KEY = /^[A-Za-z0-9_-]{87}$/

export const isNonce = (value: unknown): value is string => typeof value === "string" && NONCE.test(value)
export const isProof = (value: unknown): value is string => typeof value === "string" && PROOF.test(value)
export const isP256Key = (value: unknown): value is string => typeof value === "string" && P256_KEY.test(value)
const isBoundedString = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max

/** Parses one text frame into a JSON object, or undefined. */
export function decodeFrame(raw: unknown): JsonObject | undefined {
  if (typeof raw !== "string") return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return isJsonObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export function decodeChallenge(message: JsonObject, expected: "token" | "pair"): ChallengeMessage | undefined {
  if (message.type !== "challenge" || message.mode !== expected) return undefined
  if (!isNonce(message.relayNonce) || !isProof(message.relayProof)) return undefined
  if (expected === "token") return { type: "challenge", mode: "token", relayNonce: message.relayNonce, relayProof: message.relayProof }
  if (!isP256Key(message.relayKey)) return undefined
  return { type: "challenge", mode: "pair", relayNonce: message.relayNonce, relayKey: message.relayKey, relayProof: message.relayProof }
}

export function decodeRelayError(message: JsonObject): RelayErrorMessage | undefined {
  if (message.type !== "error") return undefined
  const code = (RELAY_ERROR_CODES as readonly unknown[]).includes(message.code) ? (message.code as RelayErrorCode) : undefined
  if (!code) return undefined
  return { type: "error", code, message: typeof message.message === "string" ? message.message.slice(0, 500) : code }
}

export function decodeReady(message: JsonObject, expected: "token" | "pair"): ReadyMessage | undefined {
  if (message.type !== "ready" || message.protocolVersion !== PROTOCOL_VERSION) return undefined
  if (!isBoundedString(message.browserId, 200) || !isBoundedString(message.browserName, 160)) return undefined
  if (expected === "pair") {
    if (typeof message.wrappedToken !== "string" || !PROOF.test(message.wrappedToken)) return undefined
    return { type: "ready", browserId: message.browserId, browserName: message.browserName, protocolVersion: PROTOCOL_VERSION, wrappedToken: message.wrappedToken }
  }
  return { type: "ready", browserId: message.browserId, browserName: message.browserName, protocolVersion: PROTOCOL_VERSION }
}

// ---------------------------------------------------------------------------------------------------------------
// Post-ready JSON-RPC

export type RpcRequest = { readonly type: "rpc"; readonly id: number; readonly method: string; readonly params: JsonObject }
export type RpcError = { readonly message: string; readonly code?: string }
export type RpcResult =
  | { readonly type: "rpc_result"; readonly id: number; readonly result: JsonObject }
  | { readonly type: "rpc_result"; readonly id: number; readonly error: RpcError }

export const RPC_METHODS = [
  "ping",
  "meeting.control",
  "tabs.create",
  "tabs.remove",
  "tabs.focus",
  "tabs.pages",
  "tabs.windows",
  "tabs.group",
  "tabs.ungroup",
  "debugger.attach",
  "debugger.detach",
  "debugger.sendCommand",
  "pageStatus.set",
  "pageStatus.clear",
  "personSend.watch",
  "net.quiet",
  "action.setBadge",
] as const
export type RpcMethod = (typeof RPC_METHODS)[number]

export function isRpcMethod(value: string): value is RpcMethod {
  return (RPC_METHODS as readonly string[]).includes(value)
}

export function decodeRpcRequest(message: JsonObject): RpcRequest | undefined {
  if (message.type !== "rpc") return undefined
  if (typeof message.id !== "number" || !Number.isSafeInteger(message.id)) return undefined
  if (typeof message.method !== "string" || message.method.length === 0) return undefined
  if (message.params !== undefined && !isJsonObject(message.params)) return undefined
  return { type: "rpc", id: message.id, method: message.method, params: isJsonObject(message.params) ? message.params : {} }
}

export function rpcSuccess(id: number, result: JsonObject): RpcResult {
  return { type: "rpc_result", id, result }
}

export function rpcFailure(id: number, error: RpcError): RpcResult {
  return { type: "rpc_result", id, error: error.code ? { message: error.message, code: error.code } : { message: error.message } }
}

// ---------------------------------------------------------------------------------------------------------------
// Events

export type DetachReason = "user_takeover" | "debugger_bar_canceled" | "tab_closed" | "other"

export type CompanionEvent =
  | { readonly event: "debugger.event"; readonly params: { tabId: number; method: string; params: JsonObject; sessionId?: string } }
  | { readonly event: "debugger.detached"; readonly params: { tabId: number; reason: DetachReason; detail?: string } }
  | { readonly event: "tab.closed"; readonly params: { tabId: number } }
  | { readonly event: "tab.popup"; readonly params: { openerTabId: number; tabId: number; url: string } }
  | { readonly event: "pageStatus.continue"; readonly params: { tabId: number } }
  | { readonly event: "personSend.pressed"; readonly params: { tabId: number; pressedAt: number; origin?: string } }
  | { readonly event: "browser.identity"; readonly params: { browserName: string; browserFamily?: BrowserFamily; profileLabel?: string } }

export function eventFrame(event: CompanionEvent): string {
  return JSON.stringify({ type: "event", event: event.event, params: event.params })
}

// ---------------------------------------------------------------------------------------------------------------
// Page status

export type PageStatusState = "running" | "waiting"
export type PageStatus = {
  readonly state: PageStatusState
  readonly label: string
  readonly detail?: string
  readonly actionLabel?: string
}

export function decodePageStatus(value: unknown): PageStatus | undefined {
  if (!isJsonObject(value)) return undefined
  if (value.state !== "running" && value.state !== "waiting") return undefined
  if (typeof value.label !== "string") return undefined
  const label = value.label.slice(0, 200)
  const detail = typeof value.detail === "string" && value.detail.length > 0 ? value.detail.slice(0, 1000) : undefined
  const actionLabel = typeof value.actionLabel === "string" && value.actionLabel.length > 0 ? value.actionLabel.slice(0, 60) : undefined
  return { state: value.state, label, ...(detail ? { detail } : {}), ...(actionLabel ? { actionLabel } : {}) }
}

// ---------------------------------------------------------------------------------------------------------------
// Reconnect timing

export const CONNECT_TIMEOUT_MS = 10_000
export const BACKOFF_BASE_MS = 500
export const BACKOFF_CAP_MS = 15_000
/** A socket that never opened usually means nothing listens there yet; retry sooner. */
export const BACKOFF_CAP_UNOPENED_MS = 3_000

/** The wait before reconnect attempt `attempt` (0-based): exponential, capped and jittered by ±25%. */
export function retryDelay(attempt: number, opened: boolean, random = Math.random()): number {
  const cap = opened ? BACKOFF_CAP_MS : BACKOFF_CAP_UNOPENED_MS
  const base = Math.min(cap, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt))
  return Math.round(base * (0.75 + random * 0.5))
}
