// The extension's WebCrypto pairing against an independent relay written with node:crypto, frame by frame, so a
// drift in any context string, separator or encoding on either side fails here.

import { createECDH, createHmac, pbkdf2Sync, randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { createHandshake, type HandshakeCredential, type HandshakeStep } from "./handshake"
import {
  base64url,
  createEcdhKeyPair,
  formatPairingCode,
  fromBase64url,
  normalizePairingCode,
  pairingCodeMaterial,
  pairingSessionKey,
  sessionProof,
  tokenExtensionProof,
  tokenRelayProof,
  unwrapToken,
} from "./pairing"
import {
  decodeChallenge,
  decodeFrame,
  decodePageStatus,
  decodeReady,
  decodeRelayError,
  decodeRpcRequest,
  decodeVersionReply,
  endpointBinding,
  eventFrame,
  helloMessage,
  isRelayPort,
  relaySocketUrl,
  relayVersionUrl,
  retryDelay,
  rpcFailure,
  RELAY_PORTS,
  type JsonObject,
} from "./protocol"

const CONTEXT = "nestor-browser-pairing-v1"
const PORT = 19980
const ENDPOINT = `127.0.0.1:${PORT}/extension`
const identity = { browserName: "Helium", browserFamily: "helium", profileLabel: "Work" } as const

const hmac = (key: string | Buffer, data: string | Buffer) => createHmac("sha256", key).update(data).digest()

/** A relay written straight from the wire contract with node:crypto. */
function nodeRelay(options: { code?: string; token?: string; browserId?: string }) {
  let expected = ""
  let sessionKey: Buffer | undefined
  return {
    challenge(hello: JsonObject): JsonObject {
      const auth = hello.auth as JsonObject
      const extensionNonce = String(auth.extensionNonce)
      const relayNonce = randomBytes(32).toString("base64url")
      if (auth.mode === "token") {
        const token = options.token ?? ""
        expected = hmac(token, `${CONTEXT}|extension|${ENDPOINT}|${relayNonce}|${extensionNonce}`).toString("base64url")
        const relayProof = hmac(token, `${CONTEXT}|relay|${ENDPOINT}|${extensionNonce}|${relayNonce}`).toString("base64url")
        return { type: "challenge", mode: "token", relayNonce, relayProof }
      }
      const material = pbkdf2Sync(options.code ?? "", `${CONTEXT}|code`, 100_000, 32, "sha256").toString("hex")
      const extensionKey = String(auth.extensionKey)
      const ecdh = createECDH("prime256v1")
      const relayKey = ecdh.generateKeys("base64url", "uncompressed")
      const secret = ecdh.computeSecret(Buffer.from(extensionKey, "base64url"))
      const prefix = Buffer.from(`${CONTEXT}|session|${ENDPOINT}|${extensionNonce}|${relayNonce}|${extensionKey}|${relayKey}|`)
      sessionKey = hmac(material, Buffer.concat([prefix, secret]))
      expected = hmac(sessionKey, `${CONTEXT}|proof|extension`).toString("base64url")
      const relayProof = hmac(sessionKey, `${CONTEXT}|proof|relay`).toString("base64url")
      return { type: "challenge", mode: "pair", relayNonce, relayKey, relayProof }
    },
    ready(authMessage: JsonObject): { frame: JsonObject; token?: string } {
      if (authMessage.type !== "auth" || authMessage.extensionProof !== expected) throw new Error("extension proof rejected")
      if (!sessionKey) return { frame: { type: "ready", browserId: options.browserId, browserName: "Helium", protocolVersion: 1 } }
      const tokenBytes = randomBytes(32)
      const mask = hmac(sessionKey, `${CONTEXT}|wrap`)
      const wrapped = Buffer.from(tokenBytes.map((byte, index) => byte ^ (mask[index] ?? 0)))
      return {
        frame: { type: "ready", browserId: "browser-1", browserName: "Helium", protocolVersion: 1, wrappedToken: wrapped.toString("base64url") },
        token: tokenBytes.toString("base64url"),
      }
    },
  }
}

function sent(step: HandshakeStep): JsonObject {
  if (step.kind !== "send") throw new Error(`expected a frame to send, got ${step.kind}`)
  const frame = decodeFrame(step.frame)
  if (!frame) throw new Error("frame is not JSON")
  return frame
}

const handshake = (credential: HandshakeCredential) =>
  createHandshake({ port: PORT, credential, extensionVersion: "0.1.0", identity })

describe("Crockford pairing codes", () => {
  it("normalizes case, separators and look-alike letters", () => {
    expect(normalizePairingCode(" oIl2 - aBcD ")).toBe("0112ABCD")
    expect(normalizePairingCode("k7qd-3mzp")).toBe("K7QD3MZP")
    expect(formatPairingCode("k7qd3mzp")).toBe("K7QD-3MZP")
  })
  it("rejects anything that is not eight Crockford characters", () => {
    for (const value of ["ABCD-EFGU", "1234", "XXXX-XXXX1", "ABCD_EFGH", "", 42, null, undefined])
      expect(normalizePairingCode(value)).toBeUndefined()
    expect(formatPairingCode("nope")).toBe("")
  })
})

describe("key derivation and proofs agree with node:crypto", () => {
  it("derives the code material with PBKDF2-SHA256, 100000 iterations, 32 bytes, hex", async () => {
    const expected = pbkdf2Sync("0112ABCD", `${CONTEXT}|code`, 100_000, 32, "sha256").toString("hex")
    expect(await pairingCodeMaterial("0112ABCD")).toBe(expected)
  })
  it("binds token proofs to role, endpoint and nonce order", async () => {
    const token = randomBytes(32).toString("base64url")
    const relay = hmac(token, `${CONTEXT}|relay|${ENDPOINT}|ext|rel`).toString("base64url")
    const extension = hmac(token, `${CONTEXT}|extension|${ENDPOINT}|rel|ext`).toString("base64url")
    expect(await tokenRelayProof(token, PORT, "ext", "rel")).toBe(relay)
    expect(await tokenExtensionProof(token, PORT, "rel", "ext")).toBe(extension)
    expect(await tokenRelayProof(token, 19978, "ext", "rel")).not.toBe(relay)
  })
  it("computes the same ECDH session key, proofs and token unwrapping", async () => {
    const extension = await createEcdhKeyPair()
    expect(fromBase64url(extension.publicKey)).toHaveLength(65)
    const relay = createECDH("prime256v1")
    const relayKey = relay.generateKeys("base64url", "uncompressed")
    const secret = await extension.deriveSecret(relayKey)
    expect(secret).toBeDefined()
    expect(Buffer.from(secret ?? new Uint8Array())).toEqual(relay.computeSecret(Buffer.from(extension.publicKey, "base64url")))
    const material = "ab".repeat(32)
    const transcript = { port: PORT, extensionNonce: "e", relayNonce: "r", extensionKey: extension.publicKey, relayKey }
    const key = await pairingSessionKey(material, secret ?? new Uint8Array(), transcript)
    const prefix = Buffer.from(`${CONTEXT}|session|${ENDPOINT}|e|r|${extension.publicKey}|${relayKey}|`)
    const nodeKey = hmac(material, Buffer.concat([prefix, Buffer.from(secret ?? new Uint8Array())]))
    expect(Buffer.from(key)).toEqual(nodeKey)
    expect(await sessionProof(key, "relay")).toBe(hmac(nodeKey, `${CONTEXT}|proof|relay`).toString("base64url"))
    const tokenBytes = randomBytes(32)
    const mask = hmac(nodeKey, `${CONTEXT}|wrap`)
    const wrapped = Buffer.from(tokenBytes.map((byte, index) => byte ^ (mask[index] ?? 0))).toString("base64url")
    expect(await unwrapToken(key, wrapped)).toBe(tokenBytes.toString("base64url"))
    expect(await unwrapToken(key, "short")).toBeUndefined()
    expect(await extension.deriveSecret(base64url(new Uint8Array(65).fill(4)))).toBeUndefined()
  })
})

describe("handshake round trips with an independent relay", () => {
  it("pairs with a code and unwraps the issued token", async () => {
    const relay = nodeRelay({ code: "0112ABCD" })
    const client = handshake({ kind: "pair", code: "0112ABCD" })
    const hello = decodeFrame(await client.start())
    expect(hello).toMatchObject({ type: "hello", protocolVersion: 1, extensionVersion: "0.1.0", browserName: "Helium", browserFamily: "helium", profileLabel: "Work", auth: { mode: "pair" } })
    const auth = sent(await client.receive(relay.challenge(hello ?? {})))
    expect(auth).toMatchObject({ type: "auth", mode: "pair" })
    const { frame, token } = relay.ready(auth)
    expect(await client.receive(frame)).toEqual({ kind: "ready", browserId: "browser-1", browserName: "Helium", token, paired: true })
  })
  it("reconnects with a token", async () => {
    const token = randomBytes(32).toString("base64url")
    const relay = nodeRelay({ token, browserId: "browser-1" })
    const client = handshake({ kind: "token", browserId: "browser-1", token })
    const hello = decodeFrame(await client.start())
    expect(hello?.auth).toMatchObject({ mode: "token", browserId: "browser-1" })
    const auth = sent(await client.receive(relay.challenge(hello ?? {})))
    expect(await client.receive(relay.ready(auth).frame)).toMatchObject({ kind: "ready", token, paired: false })
  })
  it("refuses a relay that does not know the code, and sends it no proof", async () => {
    const relay = nodeRelay({ code: "ZZZZZZZZ" })
    const client = handshake({ kind: "pair", code: "0112ABCD" })
    const step = await client.receive(relay.challenge(decodeFrame(await client.start()) ?? {}))
    expect(step).toEqual({ kind: "refuse", reason: "relay proof did not match" })
  })
  it("refuses a relay with the wrong token or answering for another browser", async () => {
    const client = handshake({ kind: "token", browserId: "browser-1", token: "a".repeat(43) })
    const wrong = nodeRelay({ token: "b".repeat(43) })
    expect((await client.receive(wrong.challenge(decodeFrame(await client.start()) ?? {}))).kind).toBe("refuse")
    const token = "c".repeat(43)
    const other = handshake({ kind: "token", browserId: "browser-1", token })
    const relay = nodeRelay({ token, browserId: "browser-2" })
    const auth = sent(await other.receive(relay.challenge(decodeFrame(await other.start()) ?? {})))
    expect(await other.receive(relay.ready(auth).frame)).toMatchObject({ kind: "refuse", reason: "relay answered for another browser" })
  })
  it("surfaces relay errors and refuses frames out of order", async () => {
    const client = handshake({ kind: "pair", code: "0112ABCD" })
    await client.start()
    expect(await client.receive({ type: "error", code: "invalid_code", message: "Check the pairing code and try again." })).toEqual({
      kind: "relay_error",
      code: "invalid_code",
      message: "Check the pairing code and try again.",
    })
    const early = handshake({ kind: "token", browserId: "b", token: "a".repeat(43) })
    await early.start()
    expect((await early.receive({ type: "ready", browserId: "b", browserName: "x", protocolVersion: 1 })).kind).toBe("refuse")
    expect((await early.receive(undefined)).kind).toBe("refuse")
  })
})

describe("protocol messages", () => {
  it("names the dedicated ports, endpoint and URLs", () => {
    expect(RELAY_PORTS).toEqual([19978, 19980, 19981, 19982, 19983, 19984, 19985, 19986, 19987])
    expect(isRelayPort(19988)).toBe(false)
    expect(endpointBinding(19978)).toBe("127.0.0.1:19978/extension")
    expect(relaySocketUrl(19978)).toBe("ws://127.0.0.1:19978/extension")
    expect(relayVersionUrl(19978)).toBe("http://127.0.0.1:19978/version")
  })
  it("accepts only Nestor's /version reply", () => {
    expect(decodeVersionReply({ name: "nestor-companion", version: "0.1.0", protocolVersion: 1, installWaiting: true })).toMatchObject({ installWaiting: true })
    expect(decodeVersionReply({ name: "other", version: "0.1.0", protocolVersion: 1, installWaiting: false })).toBeUndefined()
    expect(decodeVersionReply({ name: "nestor-companion", version: "0.1.0" })).toBeUndefined()
  })
  it("builds hello without empty optional fields", () => {
    const hello = helloMessage("0.1.0", { browserName: "Chrome" }, { mode: "token", browserId: "b", extensionNonce: "n" })
    expect(hello).toEqual({ type: "hello", protocolVersion: 1, extensionVersion: "0.1.0", browserName: "Chrome", auth: { mode: "token", browserId: "b", extensionNonce: "n" } })
  })
  it("validates challenges, ready and errors strictly", () => {
    const nonce = "n".repeat(43)
    const proof = "p".repeat(43)
    expect(decodeChallenge({ type: "challenge", mode: "token", relayNonce: nonce, relayProof: proof }, "token")).toBeDefined()
    expect(decodeChallenge({ type: "challenge", mode: "token", relayNonce: nonce, relayProof: proof }, "pair")).toBeUndefined()
    expect(decodeChallenge({ type: "challenge", mode: "pair", relayNonce: nonce, relayProof: proof, relayKey: "short" }, "pair")).toBeUndefined()
    expect(decodeReady({ type: "ready", browserId: "b", browserName: "n", protocolVersion: 2 }, "token")).toBeUndefined()
    expect(decodeReady({ type: "ready", browserId: "b", browserName: "n", protocolVersion: 1 }, "pair")).toBeUndefined()
    expect(decodeRelayError({ type: "error", code: "rate_limited", message: "slow down" })).toEqual({ type: "error", code: "rate_limited", message: "slow down" })
    expect(decodeRelayError({ type: "error", code: "teapot", message: "x" })).toBeUndefined()
  })
  it("decodes RPC requests and encodes results and events", () => {
    expect(decodeRpcRequest({ type: "rpc", id: 7, method: "ping" })).toEqual({ type: "rpc", id: 7, method: "ping", params: {} })
    expect(decodeRpcRequest({ type: "rpc", id: 1.5, method: "ping" })).toBeUndefined()
    expect(decodeRpcRequest({ type: "rpc", id: 1, method: "ping", params: [] })).toBeUndefined()
    expect(rpcFailure(3, { message: "no" })).toEqual({ type: "rpc_result", id: 3, error: { message: "no" } })
    expect(JSON.parse(eventFrame({ event: "tab.closed", params: { tabId: 4 } }))).toEqual({ type: "event", event: "tab.closed", params: { tabId: 4 } })
  })
  it("accepts page statuses of the two states only", () => {
    expect(decodePageStatus({ state: "waiting", label: "Sign in", actionLabel: "Done" })).toEqual({ state: "waiting", label: "Sign in", actionLabel: "Done" })
    expect(decodePageStatus({ state: "idle", label: "x" })).toBeUndefined()
  })
  it("backs off exponentially with a cap and jitter", () => {
    expect(retryDelay(0, true, 0.5)).toBe(500)
    expect(retryDelay(10, true, 0.5)).toBe(15_000)
    expect(retryDelay(10, false, 0.5)).toBe(3_000)
    expect(retryDelay(0, true, 0)).toBe(375)
  })
})
