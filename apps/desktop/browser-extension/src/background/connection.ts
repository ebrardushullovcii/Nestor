// The link to Nestor's desktop relay: find it on its dedicated ports, pair or prove this browser's token, then carry
// Nestor's commands until the socket goes, and come back with capped, jittered backoff. A 30-second alarm wakes a
// suspended worker to reconnect; while a socket is open, a light extension-API call every 20 s keeps the worker alive.

import { discardUnclaimedTab } from "./tabs"
import { createCommandDispatch } from "./command-dispatch"
import { createHandshake, type Handshake, type HandshakeCredential } from "../shared/handshake"
import { normalizePairingCode } from "../shared/pairing"
import {
  COMPANION_CAPABILITIES,
  CONNECT_TIMEOUT_MS,
  currentExtensionBuildId,
  decodeFrame,
  isJsonObject,
  decodeRpcRequest,
  PROTOCOL_VERSION,
  relaySocketUrl,
  retryDelay,
  BACKOFF_CAP_MS,
  type RpcRequest,
  type RpcResult,
} from "../shared/protocol"
import { decodeCredential, decodeOthers, decodePendingCode, decodeProvenPort, STORAGE, type StoredCredential } from "../shared/state"
import { nextPairOutcome, onSnapshotChanged, settlePair, snapshot, update, type PairOutcome } from "./connection-state"
import * as DebuggerHub from "./debugger-hub"
import { chooseRelay, scanRelays, waitingRelay, type FoundRelay } from "./discovery"
import { browserIdentity, detectFamily } from "./identity"
import { emit, errorText, setRelaySender } from "./link"
import { offeredCode, reloadIfUpdated } from "./own-folder"

export { companionStatus } from "./connection-state"

export const RECONNECT_ALARM = "nestor-companion-reconnect"
const KEEPALIVE_MS = 20_000
const STABLE_AFTER_MS = 5_000
/** How often an unpaired browser looks whether Nestor now waits for it. */
const UNPAIRED_POLL_MS = 2_000
const REFUSED_MS = 8_000

type Deps = {
  readonly handleRpc: (request: RpcRequest) => Promise<RpcResult>
  readonly statusChanged: () => void
  readonly onLost: () => void
}

let deps: Deps | undefined
let socket: WebSocket | undefined
let authenticated = false
let connecting = false
let deliberate = false
let attempt = 0
/** When a Nestor said it doesn't know this browser. Another Nestor here may still be the one that does. */
const refusedAt = new Map<number, Map<string, number>>()
let lastOffer: string | undefined
let retryTimer: ReturnType<typeof setTimeout> | undefined
let keepalive: ReturnType<typeof setInterval> | undefined
let stableTimer: ReturnType<typeof setTimeout> | undefined

// Never queue a stream behind a stalled browser command. The meeting
// controller releases its media tracks if this transport disappears.
export function sendMeeting(id: string, payload: unknown): boolean {
  if (!authenticated || !socket || socket.readyState !== WebSocket.OPEN) return false
  if (socket.bufferedAmount > 512_000 && !(isJsonObject(payload) && payload.type === "closed")) return false
  socket.send(JSON.stringify({ type: "meeting", id, payload }))
  return true
}

export function isConnected(): boolean {
  return authenticated
}

export function initConnection(next: Deps): void {
  deps = next
  onSnapshotChanged(next.statusChanged)
}

function scheduleRetry(opened: boolean, minimum = 0): void {
  if (deliberate || retryTimer !== undefined) return
  const delay = Math.max(minimum, retryDelay(attempt, opened))
  attempt++
  retryTimer = setTimeout(() => {
    retryTimer = undefined
    void connect()
  }, delay)
}

function clearRetry(): void {
  if (retryTimer !== undefined) clearTimeout(retryTimer)
  retryTimer = undefined
}

/** `credentials`: one for each Nestor this browser was connected to, newest first. */
type Stored = { credentials: StoredCredential[]; pendingCode: string | undefined; provenPort: number | undefined }

async function readStored(): Promise<Stored> {
  const stored = await chrome.storage.local.get([STORAGE.credential, STORAGE.others, STORAGE.pendingCode, STORAGE.provenPort])
  const credential = decodeCredential(stored[STORAGE.credential])
  return {
    credentials: [...(credential ? [credential] : []), ...decodeOthers(stored[STORAGE.others])],
    pendingCode: decodePendingCode(stored[STORAGE.pendingCode]),
    provenPort: decodeProvenPort(stored[STORAGE.provenPort]),
  }
}

/** A connection to one Nestor never replaces the one to another: both may run here at different times. */
async function storeCredentials([credential, ...others]: StoredCredential[]): Promise<void> {
  if (!credential) return chrome.storage.local.remove([STORAGE.credential, STORAGE.others])
  await chrome.storage.local.set({ [STORAGE.credential]: credential, [STORAGE.others]: others.slice(0, 4) })
}

/** Opens a connection unless one is open or being opened. */
export async function connect(): Promise<void> {
  if (deps === undefined || deliberate || connecting || socket !== undefined) return
  clearRetry()
  connecting = true
  try {
    await openConnection()
  } catch (error) {
    update({ error: { code: "internal", message: errorText(error) } })
    scheduleRetry(false)
  } finally {
    connecting = false
  }
}

const refused = (port: number, browserId: string) => Date.now() - (refusedAt.get(port)?.get(browserId) ?? 0) < REFUSED_MS

/** This Nestor doesn't know this connection, which may be from another one. */
function refusedBy(port: number, handshake: Handshake): void {
  const known = refusedAt.get(port) ?? new Map<string, number>()
  if (handshake.browserId) refusedAt.set(port, known.set(handshake.browserId, Date.now()))
}

/** Nestor waits for a browser and this one isn't connected to any: take the code it left, once. */
async function acceptOffer(found: readonly FoundRelay[]): Promise<string | undefined> {
  if (!found.some((relay) => relay.reply.installWaiting)) return undefined
  const code = await offeredCode(await detectFamily())
  if (code === lastOffer) return undefined
  lastOffer = code
  return code
}

async function openConnection(): Promise<void> {
  if (DebuggerHub.attachedTabs().length === 0 && (await reloadIfUpdated())) return
  const stored = await readStored()
  update({ paired: stored.credentials.length > 0, pendingCode: stored.pendingCode !== undefined })
  const found = await scanRelays()
  // Another Nestor may have taken the port of one that left.
  for (const port of refusedAt.keys()) if (!found.some((relay) => relay.port === port)) refusedAt.delete(port)
  const known = chooseRelay(found, stored.credentials, { provenPort: stored.provenPort, refused })
  const code = stored.pendingCode ?? (known ? undefined : await acceptOffer(found))
  const relay = (code ? undefined : known?.relay) ?? waitingRelay(found)
  if (!relay) {
    update({ state: "searching", port: null, installWaiting: false, relayVersion: null })
    if (stored.pendingCode) settlePair(false, "Nestor isn't running on this computer. Open Nestor, then try again.")
    scheduleRetry(false)
    return
  }
  update({ port: relay.port, installWaiting: relay.reply.installWaiting, relayVersion: relay.reply.version })
  if (relay.reply.protocolVersion !== PROTOCOL_VERSION) {
    const message = `Nestor speaks protocol ${relay.reply.protocolVersion}; this companion speaks ${PROTOCOL_VERSION}. Update the older one.`
    update({ state: "incompatible", error: { code: "incompatible", message } })
    settlePair(false, message)
    return
  }
  const credential: HandshakeCredential | undefined = code
    ? { kind: "pair", code }
    : known
      ? { kind: "token", browserId: known.credential.browserId, token: known.credential.token }
      : undefined
  if (!credential) {
    update({ state: relay.reply.installWaiting ? "waiting_to_pair" : "unpaired" })
    attempt = 0
    scheduleRetry(false, UNPAIRED_POLL_MS)
    return
  }
  update({ state: "connecting" })
  const handshake = createHandshake({
    port: relay.port,
    credential,
    extensionVersion: chrome.runtime.getManifest().version,
    extensionBuildId: currentExtensionBuildId(),
    capabilities: COMPANION_CAPABILITIES,
    identity: await browserIdentity(),
  })
  openSocket(relay.port, handshake)
}

function openSocket(port: number, handshake: Handshake): void {
  const current = new WebSocket(relaySocketUrl(port))
  socket = current
  authenticated = false
  let opened = false
  let queue: Promise<void> = Promise.resolve()
  const live = () => socket === current && current.readyState === WebSocket.OPEN
  const dispatch = createCommandDispatch(() => live() && authenticated, (request) => deps!.handleRpc(request))
  const timeout = setTimeout(() => {
    if (socket === current && !authenticated) {
      update({ error: { code: "timeout", message: "Nestor did not finish pairing in time." } })
      current.close(4006, "Handshake timed out")
    }
  }, CONNECT_TIMEOUT_MS)

  current.onopen = () => {
    opened = true
    queue = queue.then(async () => {
      const hello = await handshake.start()
      if (live()) current.send(hello)
    })
  }

  current.onmessage = (event: MessageEvent) => {
    const data: unknown = event.data
    queue = queue
      .then(() => {
        if (!live()) return
        if (!authenticated) return onHandshake(current, port, handshake, data)
        // Only handshake frames are connection-ordered. RPC replies carry IDs.
        void onCommand(current, data, dispatch).catch((error: unknown) =>
          console.warn("Nestor: command failed", errorText(error)))
      })
      .catch((error: unknown) => console.warn("Nestor: message handling failed", errorText(error)))
  }

  current.onclose = (event: CloseEvent) => {
    clearTimeout(timeout)
    if (socket !== current) return
    const wasAuthenticated = authenticated
    socket = undefined
    authenticated = false
    setRelaySender(undefined)
    stopKeepalive()
    if (wasAuthenticated) deps?.onLost()
    // Nestor counts every pairing attempt that reached it toward a small limit, so a code that failed once is never
    // retried automatically; one that never reached Nestor (the socket didn't open) is kept for the next attempt.
    const pairFailed = handshake.mode === "pair" && !wasAuthenticated && opened
    if (!opened) lastOffer = undefined
    void (pairFailed ? spendPendingCode() : Promise.resolve()).then(() => {
      if (deliberate) return
      if (snapshot.state === "connected" || snapshot.state === "connecting") update({ state: "connecting" })
      if (snapshot.state === "incompatible") return
      if (snapshot.error?.code === "rate_limited") return scheduleRetry(opened, BACKOFF_CAP_MS)
      // A refused code says nothing about Nestor: go straight back to this browser's token, if it has one.
      if (pairFailed) {
        attempt = 0
        return scheduleRetry(opened)
      }
      if (event.code === 4006) return scheduleRetry(opened, BACKOFF_CAP_MS)
      scheduleRetry(opened)
    })
  }

  current.onerror = () => {
    // A close event always follows; it decides what happens next.
  }
}

async function onHandshake(current: WebSocket, port: number, handshake: Handshake, data: unknown): Promise<void> {
  const step = await handshake.receive(decodeFrame(data))
  if (socket !== current || current.readyState !== WebSocket.OPEN) return
  switch (step.kind) {
    case "send":
      current.send(step.frame)
      return
    case "refuse":
      if (handshake.mode === "pair" && step.reason === "relay proof did not match") {
        // Nestor derived its proof from the code it shows; a mismatch means the code entered isn't that one.
        update({ error: { code: "invalid_code", message: "That code doesn't match the one Nestor shows. Check it and try again." } })
      } else {
        // A program posing as Nestor on this port, or a relay that lost this browser's token: it gets nothing.
        // The real one may answer on another port.
        refusedBy(port, handshake)
        update({ error: { code: "untrusted", message: "Another program answers in Nestor's place on this computer. Looking for Nestor…" } })
        current.close(1000, "Relay not trusted")
        return
      }
      current.close(4006, "Relay failed pairing")
      return
    case "relay_error":
      if (step.code === "unpaired") refusedBy(port, handshake)
      await onRelayError(step.code, step.message)
      current.close(1000, step.code)
      return
    case "ready":
      await onReady(current, port, step)
      return
  }
}

/** Nestor, already proven, says the person disconnected this browser there. */
async function forgetPairing(): Promise<void> {
  const rest = (await readStored()).credentials.filter(({ browserId }) => browserId !== snapshot.browserId)
  await storeCredentials(rest)
  update({ paired: rest.length > 0, browserId: null, browserName: null, state: "unpaired", error: null })
}

async function onRelayError(code: string, message: string): Promise<void> {
  if (code === "unpaired") {
    // Anything on this port can say so, also a second Nestor with other data. Keep the token for the one it's from.
    update({ state: "unpaired", error: { code, message: "This Nestor doesn't know this browser. Connect it in Nestor's Settings." } })
    return
  }
  if (code === "invalid_code") {
    await chrome.storage.local.remove(STORAGE.pendingCode)
    update({ pendingCode: false, error: { code, message } })
    settlePair(false, message || "Nestor didn't accept that code. Check the code shown in Nestor and try again.")
    return
  }
  if (code === "incompatible") {
    update({ state: "incompatible", error: { code, message } })
    settlePair(false, message)
    return
  }
  update({ error: { code, message } })
  settlePair(false, message)
}

async function onReady(
  current: WebSocket,
  port: number,
  step: { browserId: string; browserName: string; token: string; paired: boolean },
): Promise<void> {
  const { credentials } = await readStored()
  const before = credentials.find(({ browserId }) => browserId === step.browserId)
  const credential: StoredCredential = {
    browserId: step.browserId,
    token: step.token,
    browserName: step.browserName,
    pairedAt: step.paired ? new Date().toISOString() : (before?.pairedAt ?? new Date().toISOString()),
  }
  await storeCredentials([credential, ...credentials.filter((item) => item !== before)])
  await chrome.storage.local.set({ [STORAGE.provenPort]: port })
  if (step.paired) await chrome.storage.local.remove(STORAGE.pendingCode)
  if (socket !== current) return
  refusedAt.delete(port)
  authenticated = true
  setRelaySender((frame) => {
    if (socket === current && current.readyState === WebSocket.OPEN) current.send(frame)
  })
  startKeepalive()
  clearTimeout(stableTimer)
  stableTimer = setTimeout(() => {
    if (socket === current && authenticated) attempt = 0
  }, STABLE_AFTER_MS)
  update({
    state: "connected",
    paired: true,
    pendingCode: false,
    browserId: step.browserId,
    browserName: step.browserName,
    error: null,
    installWaiting: false,
  })
  if (step.paired) settlePair(true, `Connected to Nestor as ${step.browserName}.`)
}

async function onCommand(
  current: WebSocket,
  data: unknown,
  dispatch: ReturnType<typeof createCommandDispatch>,
): Promise<void> {
  const message = decodeFrame(data)
  if (message?.type === "rpc_cancel" && typeof message.id === "number") {
    dispatch.cancelQueued(message.id)
    return
  }
  if (message?.type === "error" && message.code === "unpaired") return forgetPairing()
  const request = message ? decodeRpcRequest(message) : undefined
  if (!request || !deps) return
  const result = await dispatch(request)
  if (!result) return
  if (socket === current && current.readyState === WebSocket.OPEN) current.send(JSON.stringify(result))
  else if (request.method === "tabs.create" && request.params.group !== false &&
    "result" in result && typeof result.result.tabId === "number") await discardUnclaimedTab(result.result.tabId)
}

async function spendPendingCode(): Promise<void> {
  await chrome.storage.local.remove(STORAGE.pendingCode)
  update({ pendingCode: false })
  settlePair(false, snapshot.error?.message ?? "Pairing did not complete. Ask Nestor for a new code and try again.")
}

function startKeepalive(): void {
  stopKeepalive()
  keepalive = setInterval(() => {
    void chrome.runtime.getPlatformInfo().catch(() => undefined)
  }, KEEPALIVE_MS)
}

function stopKeepalive(): void {
  if (keepalive !== undefined) clearInterval(keepalive)
  keepalive = undefined
}

function closeSocket(code: number, reason: string): void {
  const current = socket
  if (!current) return
  current.close(code, reason)
}

/** Starts over: drops the current socket (its close is ignored) and connects again now. */
function restart(): void {
  clearRetry()
  attempt = 0
  const current = socket
  socket = undefined
  if (current) {
    authenticated = false
    setRelaySender(undefined)
    stopKeepalive()
    deps?.onLost()
    current.close(1000, "Restarting")
  }
  void connect()
}

/** Pairs with a code from Nestor; resolves when Nestor accepts or refuses it. */
export async function pairWithCode(input: string): Promise<PairOutcome> {
  const code = normalizePairingCode(input)
  if (!code) return { ok: false, message: "That isn't a connection code. It looks like XXXX-XXXX and is shown in Nestor." }
  deliberate = false
  refusedAt.clear()
  await chrome.storage.local.set({ [STORAGE.pendingCode]: code })
  update({ pendingCode: true, error: null })
  const result = nextPairOutcome()
  restart()
  return result
}

/** The person disconnects this browser: forget the token, let go of every tab and stay offline until re-paired. */
export async function disconnect(): Promise<void> {
  deliberate = true
  clearRetry()
  await DebuggerHub.detachAll()
  await chrome.storage.local.remove([STORAGE.credential, STORAGE.others, STORAGE.pendingCode, STORAGE.provenPort])
  closeSocket(1000, "Disconnected by the user")
  socket = undefined
  authenticated = false
  setRelaySender(undefined)
  stopKeepalive()
  deps?.onLost()
  update({ state: "unpaired", paired: false, pendingCode: false, browserId: null, browserName: null, error: null })
}

export function reconnect(): void {
  deliberate = false
  refusedAt.clear()
  restart()
}

/** The person renamed this browser or profile: tell Nestor at once. */
export async function announceIdentity(): Promise<void> {
  if (!authenticated) return
  const identity = await browserIdentity()
  emit({ event: "browser.identity", params: { ...identity } })
  // Nestor renames the browser to what it was told; show that without waiting for the next reconnect.
  update({ browserName: identity.browserName })
}

export async function setupReconnectAlarm(): Promise<void> {
  await chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 })
}

/** The alarm (or a page opening) nudges a connection that is idle between retries. */
export function nudge(): void {
  if (socket !== undefined || connecting || deliberate) return
  clearRetry()
  void connect()
}
