// What the connection knows about itself, for the onboarding and settings pages, and the waiters for the outcome of
// a pairing the person started there.

import type { CompanionStatus, ConnectionState, StatusError } from "../shared/state"
import * as DebuggerHub from "./debugger-hub"
import { detectFamily, familyName, readSettings } from "./identity"

export type PairOutcome = { ok: boolean; message: string }
type PairWaiter = (result: PairOutcome) => void

const PAIR_RESULT_TIMEOUT_MS = 25_000
const pairWaiters = new Set<PairWaiter>()
let changed: () => void = () => undefined

export const snapshot = {
  state: "searching" as ConnectionState,
  port: null as number | null,
  installWaiting: false,
  relayVersion: null as string | null,
  browserId: null as string | null,
  browserName: null as string | null,
  paired: false,
  pendingCode: false,
  error: null as StatusError | null,
}

export function onSnapshotChanged(listener: () => void): void {
  changed = listener
}

export function update(patch: Partial<typeof snapshot>): void {
  Object.assign(snapshot, patch)
  changed()
}

/** Resolves the waiting pages with how the pairing ended. */
export function settlePair(ok: boolean, message: string): void {
  for (const waiter of pairWaiters) waiter({ ok, message })
  pairWaiters.clear()
}

/** The outcome of the next pairing, or a timeout message if Nestor never answers. */
export function nextPairOutcome(): Promise<PairOutcome> {
  return new Promise<PairOutcome>((resolve) => {
    const waiter: PairWaiter = (outcome) => {
      clearTimeout(timer)
      resolve(outcome)
    }
    const timer = setTimeout(() => {
      pairWaiters.delete(waiter)
      resolve({ ok: false, message: "Nestor didn't answer in time. Make sure it shows a connection code, then try again." })
    }, PAIR_RESULT_TIMEOUT_MS)
    pairWaiters.add(waiter)
  })
}

export async function companionStatus(): Promise<CompanionStatus> {
  const settings = await readSettings()
  const family = await detectFamily()
  return {
    ...snapshot,
    detectedBrowser: familyName(family),
    browserFamily: family,
    extensionVersion: chrome.runtime.getManifest().version,
    activeTabs: DebuggerHub.attachedTabs().length,
    settings,
  }
}
