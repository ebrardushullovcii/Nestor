// Finding Nestor's relay on this computer: every dedicated port is asked for its open /version at once, and only a
// reply that names itself `nestor-companion` counts. The probe sends no credentials, so whatever holds a port learns
// nothing from it; trust comes only from the pairing proofs afterwards.

import {
  decodeVersionReply,
  PROBE_HEADER,
  PROBE_HEADER_VALUE,
  RELAY_PORTS,
  relayVersionUrl,
  type VersionReply,
} from "../shared/protocol"

export const PROBE_TIMEOUT_MS = 800

export type FoundRelay = { readonly port: number; readonly reply: VersionReply }

export async function probePort(port: number, timeoutMs = PROBE_TIMEOUT_MS): Promise<FoundRelay | undefined> {
  try {
    const response = await fetch(relayVersionUrl(port), {
      headers: { [PROBE_HEADER]: PROBE_HEADER_VALUE },
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status !== 200) return undefined
    const reply = decodeVersionReply(await response.json().catch(() => undefined))
    return reply ? { port, reply } : undefined
  } catch {
    return undefined
  }
}

/** Every port Nestor answers on, in dial order. */
export async function scanRelays(timeoutMs = PROBE_TIMEOUT_MS): Promise<FoundRelay[]> {
  const answers = await Promise.all(RELAY_PORTS.map((port) => probePort(port, timeoutMs)))
  return answers.filter((answer): answer is FoundRelay => answer !== undefined)
}

/**
 * The relay to dial: for a code, the one waiting for a pairing; otherwise the port that last proved itself, then the
 * first in dial order.
 */
export function chooseRelay(found: readonly FoundRelay[], options: { pairing: boolean; provenPort?: number | undefined }): FoundRelay | undefined {
  if (found.length === 0) return undefined
  if (options.pairing) {
    const waiting = found.find((relay) => relay.reply.installWaiting)
    if (waiting) return waiting
  }
  if (options.provenPort !== undefined) {
    const proven = found.find((relay) => relay.port === options.provenPort)
    if (proven) return proven
  }
  return found[0]
}
