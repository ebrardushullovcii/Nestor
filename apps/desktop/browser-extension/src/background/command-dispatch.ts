import { rpcFailure, type RpcRequest, type RpcResult } from "../shared/protocol"

// One connection serves the entire browser. Keep mutations ordered on the
// affected tab. Other tabs, and the dialog or detach that releases a hung
// command, must not wait for that command to finish.
export function createCommandDispatch(
  live: () => boolean,
  run: (request: RpcRequest) => Promise<RpcResult>,
) {
  const pending = new Map<number, { tail: Promise<void>; stopped: boolean }>()
  const queued = new Set<number>()
  const dispatch = async (request: RpcRequest): Promise<RpcResult | undefined> => {
    if (!live()) return
    const { tabId } = request.params
    // Bringing forward a tab on request and posting the handoff card do
    // not issue page actions. A stalled debugger must not strand either.
    if (typeof tabId !== "number" || request.method === "net.quiet" ||
      request.method === "tabs.focus" || request.method === "pageStatus.set" ||
      request.method === "pageStatus.clear" || request.method === "personSend.watch" ||
      (request.method === "debugger.sendCommand" && request.params.method === "Page.handleJavaScriptDialog"))
      return run(request)

    const previous = pending.get(tabId)
    if (request.method === "tabs.remove" || request.method === "debugger.detach") {
      if (previous) previous.stopped = true
      pending.delete(tabId)
      return run(request)
    }
    const lane = previous ?? { tail: Promise.resolve(), stopped: false }
    queued.add(request.id)
    const work = lane.tail.then(() => {
      if (!queued.delete(request.id) || !live()) return
      if (lane.stopped) return rpcFailure(request.id, { code: "tab_closed", message: "The tab was closed or detached." })
      return run(request)
    })
    const tail = work.then(() => undefined, () => undefined)
    lane.tail = tail
    pending.set(tabId, lane)
    try {
      return await work
    } finally {
      if (pending.get(tabId)?.tail === tail) pending.delete(tabId)
    }
  }
  // Cancellation is advisory and applies only to work that has not
  // started. Never repeat or claim to have undone an in-flight command.
  return Object.assign(dispatch, { cancelQueued: (id: number) => queued.delete(id) })
}
