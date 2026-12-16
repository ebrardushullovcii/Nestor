import { describe, expect, it } from "vitest"
import { createNetQuiet, QUIET_MS, STALE_MS, type Clock } from "./net-quiet"

function fakeClock() {
  let now = 0
  let next = 1
  const timers = new Map<number, { at: number; run: () => void }>()
  const clock: Clock = {
    now: () => now,
    setTimeout: (run, ms) => {
      const id = next++
      timers.set(id, { at: now + ms, run })
      return id
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number)
    },
  }
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      timers.delete(due[0])
      now = due[1].at
      due[1].run()
    }
    now = end
  }
  return { clock, advance }
}

describe("net.quiet", () => {
  it("answers quiet at once for a tab with no tracked document", async () => {
    const tracker = createNetQuiet({ isTracked: () => true, clock: fakeClock().clock })
    expect(await tracker.query(1, 1_000)).toBe(true)
  })

  it("waits for in-flight requests to finish and the quiet window to pass", async () => {
    const { clock, advance } = fakeClock()
    const tracker = createNetQuiet({ isTracked: () => true, clock })
    tracker.committed(1)
    tracker.started(1, "a")
    let answer: boolean | undefined
    void tracker.query(1, 5_000).then((quiet) => (answer = quiet))
    advance(200)
    tracker.finished(1, "a")
    advance(QUIET_MS - 1)
    await Promise.resolve()
    expect(answer).toBeUndefined()
    advance(1)
    await Promise.resolve()
    expect(answer).toBe(true)
  })

  it("stops counting a request that has been in flight longer than the stale limit", async () => {
    const { clock, advance } = fakeClock()
    const tracker = createNetQuiet({ isTracked: () => true, clock })
    tracker.committed(1)
    tracker.started(1, "long-poll")
    const result = tracker.query(1, 10_000)
    advance(STALE_MS + QUIET_MS)
    expect(await result).toBe(true)
  })

  it("answers not quiet when the timeout passes first, and ignores untracked tabs", async () => {
    const { clock, advance } = fakeClock()
    const tracker = createNetQuiet({ isTracked: (tabId) => tabId === 1, clock })
    tracker.committed(1)
    const result = tracker.query(1, 300)
    advance(100)
    tracker.started(1, "b")
    advance(200)
    expect(await result).toBe(false)
    tracker.started(2, "c")
    expect(await tracker.query(2, 100)).toBe(true)
  })
})
