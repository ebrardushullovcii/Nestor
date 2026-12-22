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
import type { StoredCredential } from "../shared/state"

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

/** The Nestor a code is for: the one waiting for a pairing. */
export function waitingRelay(relays: readonly FoundRelay[]): FoundRelay | undefined {
  return relays.find((relay) => relay.reply.installWaiting) ?? relays[0]
}

/**
 * The next Nestor to try and the connection to try there: the newest connection first, at the port that last proved
 * itself, then in dial order. Undefined when every Nestor here has just refused all of them.
 */
export function chooseRelay(
  relays: readonly FoundRelay[],
  credentials: readonly StoredCredential[],
  options: { provenPort?: number | undefined; refused: (port: number, browserId: string) => boolean },
): { relay: FoundRelay; credential: StoredCredential } | undefined {
  const proven = (relay: FoundRelay) => Number(relay.port === options.provenPort)
  const inOrder = [...relays].sort((a, b) => proven(b) - proven(a))
  for (const credential of credentials) {
    const relay = inOrder.find(({ port }) => !options.refused(port, credential.browserId))
    if (relay) return { relay, credential }
  }
  return undefined
}
