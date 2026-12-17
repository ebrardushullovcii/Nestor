import { afterEach, expect, test, vi } from "vitest"
import { createNetQuiet } from "./net-quiet"
import { isWaiting } from "./page-status"
import { createRpcHandlers } from "./rpc"

afterEach(() => vi.unstubAllGlobals())

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

function companion() {
  const done = () => Promise.resolve()
  const badge = vi.fn(done)
  const clear = vi.fn(() => Promise.resolve(true))
  const message = vi.fn(done)
  const create = vi.fn(() => Promise.resolve("notice"))
  vi.stubGlobal("chrome", {
    action: { setBadgeText: badge, setBadgeBackgroundColor: done, setBadgeTextColor: done, setTitle: done },
    notifications: { clear, create },
    tabs: { sendMessage: message, get: () => Promise.resolve({ active: false }) },
    runtime: { getURL: (file: string) => file },
  })
  const handlers = createRpcHandlers({ netQuiet: createNetQuiet({ isTracked: () => true }) })
  return { badge, clear, message, create, set: handlers["pageStatus.set"], remove: handlers["pageStatus.clear"] }
}

test.each(["badge", "notification", "card"])("a stalled %s cannot hold the clear RPC or the other cleanup calls", async part => {
  const { badge, clear, message, set, remove } = companion()
  const tabId = 42
  await set({ tabId, status: { state: "waiting", label: "Resume" } })
  expect(isWaiting(tabId)).toBe(true)
  const stalled = deferred()
  if (part === "badge") badge.mockReturnValueOnce(stalled.promise)
  if (part === "notification") clear.mockReturnValueOnce(stalled.promise.then(() => true))
  if (part === "card") message.mockReturnValueOnce(stalled.promise)
  const clearing = remove({ tabId })
  try {
    const result = await Promise.race([clearing, new Promise(resolve => setImmediate(() => resolve("blocked")))])
    expect(result).toEqual({ ok: true })
    expect(isWaiting(tabId)).toBe(false)
    expect(badge).toHaveBeenLastCalledWith({ tabId, text: "" })
    expect(clear).toHaveBeenCalledWith("nestor-waiting-42")
    expect(message).toHaveBeenLastCalledWith(tabId, { action: "nestor.pageStatus.clear" }, { frameId: 0 })
  } finally {
    stalled.resolve()
    await clearing
  }
})

test("a delayed waiting card cannot recreate the notification after clear", async () => {
  const { message, create, set, remove } = companion()
  const sent = deferred()
  const reply = deferred()
  message.mockImplementationOnce(() => {
    sent.resolve()
    return reply.promise
  })
  const waiting = set({ tabId: 43, status: { state: "waiting", label: "Continue" } })
  await sent.promise
  await remove({ tabId: 43 })
  reply.resolve()
  await waiting
  expect(create).not.toHaveBeenCalled()
  expect(isWaiting(43)).toBe(false)
})
