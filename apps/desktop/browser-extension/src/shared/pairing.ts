// The extension half of Nestor's browser pairing (nestor-browser-pairing-v1), on WebCrypto only.
//
// A short single-use code shown in Nestor is exchanged once, over ephemeral ECDH P-256, for a per-browser token. Every
// later connection proves that token with HMACs over fresh nonces and the relay link (`127.0.0.1:<port>/extension`),
// so a proof can't be replayed on another port. Nothing the relay sends is obeyed before it proved itself.

import { endpointBinding, isP256Key, PAIRING_CONTEXT } from "./protocol"

const encoder = new TextEncoder()
const CROCKFORD_CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/
export const PBKDF2_ITERATIONS = 100_000

/** A typed or linked code in canonical 8-character Crockford Base32, or undefined when it can't be one. */
export function normalizePairingCode(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined
  const code = input.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0")
  return CROCKFORD_CODE.test(code) ? code : undefined
}

/** `XXXX-XXXX`, or "" when the input is not a pairing code. */
export function formatPairingCode(input: unknown): string {
  const code = normalizePairingCode(input)
  return code ? `${code.slice(0, 4)}-${code.slice(4)}` : ""
}

export function base64url(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function utf8(text: string): Uint8Array<ArrayBuffer> {
  const encoded = encoder.encode(text)
  const bytes = new Uint8Array(encoded.length)
  bytes.set(encoded)
  return bytes
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}

/** A fresh 32-byte nonce, base64url (43 characters). */
export function randomNonce(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)))
}

/** Compares two secrets without returning early on the first difference. */
export function constantTimeEqual(expected: string, actual: unknown): boolean {
  if (typeof actual !== "string" || actual.length !== expected.length) return false
  let difference = 0
  for (let index = 0; index < expected.length; index++) difference |= expected.charCodeAt(index) ^ actual.charCodeAt(index)
  return difference === 0
}

export async function hmacSha256(key: Uint8Array<ArrayBuffer>, message: string | Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const imported = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, typeof message === "string" ? utf8(message) : message))
}

/** hex(PBKDF2-SHA256(code, "nestor-browser-pairing-v1|code", 100000, 32 bytes)): what the relay stores for a code. */
export async function pairingCodeMaterial(normalizedCode: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", utf8(normalizedCode), "PBKDF2", false, ["deriveBits"])
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: utf8(`${PAIRING_CONTEXT}|code`), iterations: PBKDF2_ITERATIONS },
    key,
    256,
  )
  return hex(new Uint8Array(bits))
}

// ---------------------------------------------------------------------------------------------------------------
// Token mode

/** What the relay must send in a token challenge. */
export async function tokenRelayProof(token: string, port: number, extensionNonce: string, relayNonce: string): Promise<string> {
  const message = `${PAIRING_CONTEXT}|relay|${endpointBinding(port)}|${extensionNonce}|${relayNonce}`
  return base64url(await hmacSha256(utf8(token), message))
}

/** What the extension answers a verified token challenge with. */
export async function tokenExtensionProof(token: string, port: number, relayNonce: string, extensionNonce: string): Promise<string> {
  const message = `${PAIRING_CONTEXT}|extension|${endpointBinding(port)}|${relayNonce}|${extensionNonce}`
  return base64url(await hmacSha256(utf8(token), message))
}

// ---------------------------------------------------------------------------------------------------------------
// Pair mode

export type EcdhKeyPair = {
  /** base64url of the raw 65-byte uncompressed P-256 public key. */
  readonly publicKey: string
  /** The 32-byte ECDH secret with the peer's public key, or undefined when the peer key is not a P-256 point. */
  deriveSecret(peerPublicKey: unknown): Promise<Uint8Array<ArrayBuffer> | undefined>
}

export async function createEcdhKeyPair(): Promise<EcdhKeyPair> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])
  const publicKey = base64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)))
  return {
    publicKey,
    async deriveSecret(peer) {
      if (!isP256Key(peer)) return undefined
      const raw = fromBase64url(peer)
      if (raw.length !== 65 || raw[0] !== 0x04) return undefined
      try {
        const key = await crypto.subtle.importKey("raw", raw, { name: "ECDH", namedCurve: "P-256" }, false, [])
        return new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: key }, pair.privateKey, 256))
      } catch {
        return undefined
      }
    },
  }
}

export type PairTranscript = {
  readonly port: number
  readonly extensionNonce: string
  readonly relayNonce: string
  readonly extensionKey: string
  readonly relayKey: string
}

/**
 * HMAC-SHA256(utf8(material), utf8("<ctx>|session|<endpoint>|<extNonce>|<relayNonce>|<extKey>|<relayKey>|") ‖ secret).
 */
export async function pairingSessionKey(material: string, sharedSecret: Uint8Array<ArrayBuffer>, transcript: PairTranscript): Promise<Uint8Array<ArrayBuffer>> {
  const prefix = utf8(
    `${PAIRING_CONTEXT}|session|${endpointBinding(transcript.port)}|${transcript.extensionNonce}|${transcript.relayNonce}|${transcript.extensionKey}|${transcript.relayKey}|`,
  )
  const message = new Uint8Array(prefix.length + sharedSecret.length)
  message.set(prefix)
  message.set(sharedSecret, prefix.length)
  return hmacSha256(utf8(material), message)
}

export async function sessionProof(sessionKey: Uint8Array<ArrayBuffer>, role: "relay" | "extension"): Promise<string> {
  return base64url(await hmacSha256(sessionKey, `${PAIRING_CONTEXT}|proof|${role}`))
}

/** The token the relay masked with HMAC(sessionKey, "<ctx>|wrap"), or undefined when it isn't 32 masked bytes. */
export async function unwrapToken(sessionKey: Uint8Array<ArrayBuffer>, wrapped: unknown): Promise<string | undefined> {
  if (typeof wrapped !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(wrapped)) return undefined
  const bytes = fromBase64url(wrapped)
  if (bytes.length !== 32) return undefined
  const mask = await hmacSha256(sessionKey, `${PAIRING_CONTEXT}|wrap`)
  const token = new Uint8Array(32)
  for (let index = 0; index < 32; index++) token[index] = (bytes[index] ?? 0) ^ (mask[index] ?? 0)
  return base64url(token)
}
