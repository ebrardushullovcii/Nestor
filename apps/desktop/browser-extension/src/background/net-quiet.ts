// Whether a Nestor tab's network went quiet (`net.quiet`): no request that a page waits on in flight, and none started
// or finished for QUIET_MS. Observe-only webRequest listeners; requests of tabs Nestor doesn't work in are ignored at
// the first check. A query answers at once when the tab is already quiet, otherwise it keeps a single timer that only
// a finished request moves.

export const QUIET_MS = 500
/** A request in flight longer than this (long poll, stream, beacon) no longer keeps the tab busy. */
export const STALE_MS = 1_500
export const DEFAULT_TIMEOUT_MS = 5_000
export const MAX_TIMEOUT_MS = 30_000

const WATCHED: chrome.webRequest.ResourceType[] = ["main_frame", "sub_frame", "script", "xmlhttprequest", "other"]

export type Clock = {
  now(): number
  setTimeout(run: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

type Waiter = { deadline: number; timer: unknown; resolve: (quiet: boolean) => void }
type TabState = { readonly inflight: Map<string, number>; last: number; readonly waiters: Set<Waiter> }

export function createNetQuiet(input: { isTracked: (tabId: number) => boolean; clock?: Clock }) {
  const clock = input.clock ?? realClock
  const tabs = new Map<number, TabState>()

  const stateOf = (tabId: number): TabState => {
    let state = tabs.get(tabId)
    if (!state) {
      state = { inflight: new Map(), last: clock.now(), waiters: new Set() }
      tabs.set(tabId, state)
    }
    return state
  }

  /** Whether the tab is quiet now, and the earliest it can become quiet if nothing else happens. */
  const status = (state: TabState) => {
    const now = clock.now()
    let busy = 0
    let youngest = -Infinity
    for (const at of state.inflight.values())
      if (now - at < STALE_MS) {
        busy++
        youngest = Math.max(youngest, at)
      }
    const quiet = busy === 0 && now - state.last >= QUIET_MS
    const next = Math.max(state.last + QUIET_MS, busy ? youngest + STALE_MS : -Infinity)
    return { now, quiet, next }
  }

  const settle = (state: TabState, waiter: Waiter, quiet: boolean) => {
    clock.clearTimeout(waiter.timer)
    state.waiters.delete(waiter)
    waiter.resolve(quiet)
  }

  const check = (state: TabState, waiter: Waiter) => {
    const { now, quiet, next } = status(state)
    if (quiet || now >= waiter.deadline) return settle(state, waiter, quiet)
    clock.clearTimeout(waiter.timer)
    waiter.timer = clock.setTimeout(() => check(state, waiter), Math.max(0, Math.min(next, waiter.deadline) - now))
  }

  const started = (tabId: number, requestId: string) => {
    if (!input.isTracked(tabId)) return
    const state = stateOf(tabId)
    const at = clock.now()
    state.inflight.set(requestId, at)
    state.last = at
  }

  const finished = (tabId: number, requestId: string) => {
    const state = tabs.get(tabId)
    if (!state) return
    state.inflight.delete(requestId)
    state.last = clock.now()
    for (const waiter of [...state.waiters]) check(state, waiter)
  }

  /** A new document in the tab: the old one's requests no longer count. */
  const committed = (tabId: number) => {
    if (!input.isTracked(tabId)) return
    const state = stateOf(tabId)
    state.inflight.clear()
    state.last = clock.now()
    for (const waiter of [...state.waiters]) check(state, waiter)
  }

  const query = (tabId: number, timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<boolean> => {
    const state = tabs.get(tabId)
    if (!state) return Promise.resolve(true)
    const bounded = Math.min(MAX_TIMEOUT_MS, Math.max(0, Number.isFinite(timeoutMs) ? timeoutMs : DEFAULT_TIMEOUT_MS))
    return new Promise((resolve) => {
      const waiter: Waiter = { deadline: clock.now() + bounded, timer: undefined, resolve }
      state.waiters.add(waiter)
      check(state, waiter)
    })
  }

  const forget = (tabId: number) => {
    const state = tabs.get(tabId)
    if (!state) return
    tabs.delete(tabId)
    for (const waiter of [...state.waiters]) settle(state, waiter, true)
  }

  return { started, finished, committed, query, forget }
}

export type NetQuiet = ReturnType<typeof createNetQuiet>

export function installNetQuietListeners(tracker: NetQuiet): void {
  const filter = { urls: ["<all_urls>"], types: WATCHED }
  chrome.webRequest.onBeforeRequest.addListener((details) => {
    tracker.started(details.tabId, details.requestId)
    return undefined
  }, filter)
  chrome.webRequest.onCompleted.addListener((details) => {
    tracker.finished(details.tabId, details.requestId)
    return undefined
  }, filter)
  chrome.webRequest.onErrorOccurred.addListener((details) => {
    tracker.finished(details.tabId, details.requestId)
    return undefined
  }, filter)
  chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId !== 0 || details.documentLifecycle === "prerender") return
    tracker.committed(details.tabId)
  })
}
