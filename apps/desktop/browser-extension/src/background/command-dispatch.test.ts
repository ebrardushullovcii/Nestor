import { expect, test } from "vitest"
import { rpcSuccess, type RpcRequest } from "../shared/protocol"
import { createCommandDispatch } from "./command-dispatch"

const command = (id: number, tabId?: number, method = "debugger.sendCommand", cdp = "Runtime.callFunctionOn"): RpcRequest =>
  ({ type: "rpc", method, id, params: { tabId, method: cdp } })

function blockedTab() {
  const calls: number[] = []
  let live = true
  let release!: () => void
  const stalled = new Promise<void>(resolve => { release = resolve })
  const dispatch = createCommandDispatch(() => live, async (request) => {
    calls.push(request.id)
    if (request.id === 1) await stalled
    return rpcSuccess(request.id, {})
  })
  const first = dispatch(command(1, 17))
  const next = dispatch(command(2, 17))
  return { first, next, calls, dispatch, release, disconnect: () => { live = false } }
}

test("a stalled tab leaves Apply, connection checks, tab creation and dialog dismissal responsive", async () => {
  const { first, next, calls, dispatch, release } = blockedTab()
  await Promise.all([
    dispatch(command(3, 18)),
    dispatch(command(4, undefined, "ping")),
    dispatch(command(5, undefined, "tabs.create")),
    dispatch(command(6, 17, "debugger.sendCommand", "Page.handleJavaScriptDialog")),
    dispatch(command(7, 17, "pageStatus.set")),
    dispatch(command(8, 17, "tabs.focus")),
    dispatch(command(9, 17, "pageStatus.clear")),
    dispatch(command(10, 17, "personSend.watch")),
  ])
  expect(calls.toSorted((a, b) => a - b)).toEqual([1, 3, 4, 5, 6, 7, 8, 9, 10])
  release()
  await Promise.all([first, next])
  expect(calls.at(-1)).toBe(2)
})

test.each(["tabs.remove", "debugger.detach"])("%s interrupts a busy tab and cancels queued writes", async method => {
  const { first, next, calls, dispatch, release } = blockedTab()
  await Promise.resolve()
  await dispatch(command(3, 17, method))
  expect(calls).toEqual([1, 3])
  release()
  await first
  expect(await next).toMatchObject({ id: 2, error: { code: "tab_closed" } })
  expect(calls).toEqual([1, 3])
})

test("an old socket cannot dispatch queued actions after reconnection", async () => {
  const { first, next, calls, disconnect, release } = blockedTab()
  await Promise.resolve()
  disconnect()
  release()
  await Promise.all([first, next])
  expect(calls).toEqual([1])
})

test("a timed-out command still queued behind a busy tab never executes later", async () => {
  const { first, next, calls, dispatch, release } = blockedTab()
  await Promise.resolve()
  expect(dispatch.cancelQueued(1)).toBe(false)
  expect(dispatch.cancelQueued(2)).toBe(true)
  release()
  await Promise.all([first, next])
  expect(calls).toEqual([1])
})
