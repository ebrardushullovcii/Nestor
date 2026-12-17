import { JSDOM } from "jsdom"
import { afterEach, expect, test, vi } from "vitest"
import { installPersonSendObserver } from "../content/person-send-observer"
import { setRelaySender } from "./link"
import { createNetQuiet } from "./net-quiet"
import {
  clearAllPersonSendWatches,
  forgetPersonSendWatch,
  installPersonSendListeners,
  isWatchingPersonSend,
} from "./person-send"
import { createRpcHandlers } from "./rpc"

afterEach(() => {
  clearAllPersonSendWatches()
  setRelaySender(undefined)
  vi.unstubAllGlobals()
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function setupExtension() {
  const emitted: unknown[] = []
  setRelaySender((frame) => emitted.push(JSON.parse(frame)))

  const messageListeners: Array<
    (
      message: unknown,
      sender: { id?: string; tab?: { id?: number }; frameId?: number },
      sendResponse: (response?: unknown) => void,
    ) => unknown
  > = []
  const committedListeners: Array<
    (details: { tabId: number; frameId: number; url: string; documentLifecycle?: string }) => void
  > = []

  const executeScript = vi.fn(() => Promise.resolve([]))
  const sendMessage = vi.fn(() => Promise.resolve())

  vi.stubGlobal("chrome", {
    runtime: {
      id: "ext-id",
      onMessage: { addListener: (fn: (typeof messageListeners)[number]) => messageListeners.push(fn) },
    },
    scripting: { executeScript },
    tabs: { sendMessage },
    webNavigation: {
      onCommitted: { addListener: (fn: (typeof committedListeners)[number]) => committedListeners.push(fn) },
    },
  })

  installPersonSendListeners()
  const handlers = createRpcHandlers({ netQuiet: createNetQuiet({ isTracked: () => true }) })

  return {
    emitted,
    executeScript,
    sendMessage,
    watch: handlers["personSend.watch"],
    emitMessage: (message: unknown, sender: { id?: string; tab?: { id?: number }; frameId?: number }) => {
      let reply: unknown
      for (const listener of messageListeners) listener(message, sender, (response) => { reply = response })
      return reply
    },
    emitCommitted: (details: { tabId: number; frameId: number; url: string; documentLifecycle?: string }) => {
      for (const listener of committedListeners) listener(details)
    },
  }
}

test("personSend.watch injects into all frames and newly committed post-takeover iframes only on watched tabs", async () => {
  const ext = setupExtension()
  const tabId = 51

  // Unwatched tab: committed frames and pressed messages are completely ignored.
  ext.emitCommitted({ tabId: 99, frameId: 5, url: "https://ats.example/iframe" })
  expect(ext.executeScript).not.toHaveBeenCalled()
  ext.emitMessage(
    { action: "nestor.personSend.pressed", pressedAt: 1_700_000_000_000, origin: "https://ats.example" },
    { id: "ext-id", tab: { id: 99 }, frameId: 5 },
  )
  expect(ext.emitted).toHaveLength(0)

  // Enable watch on tabId.
  await ext.watch({ tabId, enabled: true })
  expect(isWatchingPersonSend(tabId)).toBe(true)
  expect(ext.executeScript).toHaveBeenCalledWith({
    target: { tabId, allFrames: true },
    files: ["content.js"],
    injectImmediately: true,
  })
  expect(ext.sendMessage).toHaveBeenCalledWith(tabId, { action: "nestor.personSend.set", enabled: true })

  // Prerender navigation on watched tab is ignored.
  ext.executeScript.mockClear()
  ext.sendMessage.mockClear()
  ext.emitCommitted({ tabId, frameId: 12, url: "https://ats.example/prerender", documentLifecycle: "prerender" })
  expect(ext.executeScript).not.toHaveBeenCalled()

  // Post-takeover subframe commits on watched tab -> immediately injected and armed.
  ext.emitCommitted({ tabId, frameId: 42, url: "https://ats.example/embedded-form" })
  await vi.waitFor(() =>
    expect(ext.executeScript).toHaveBeenCalledWith({
      target: { tabId, frameIds: [42] },
      files: ["content.js"],
      injectImmediately: true,
    }),
  )
  await vi.waitFor(() =>
    expect(ext.sendMessage).toHaveBeenCalledWith(
      tabId,
      { action: "nestor.personSend.set", enabled: true },
      { frameId: 42 },
    ),
  )

  // Subframe ready query reports watchPersonSend=true.
  expect(ext.emitMessage({ action: "nestor.personSend.ready" }, { id: "ext-id", tab: { id: tabId }, frameId: 42 })).toEqual({
    watchPersonSend: true,
  })

  // Press from post-takeover subframe emits over relay immediately.
  ext.emitMessage(
    { action: "nestor.personSend.pressed", pressedAt: 1_700_000_001_000, origin: "https://ats.example" },
    { id: "ext-id", tab: { id: tabId }, frameId: 42 },
  )
  expect(ext.emitted).toEqual([
    {
      type: "event",
      event: "personSend.pressed",
      params: { tabId, pressedAt: 1_700_000_001_000, origin: "https://ats.example" },
    },
  ])

  // Disarming is non-blocking even if tabs.sendMessage stalls, and stops further emits.
  const stalled = deferred()
  ext.sendMessage.mockReturnValueOnce(stalled.promise)
  const disabling = ext.watch({ tabId, enabled: false })
  try {
    const raced = await Promise.race([disabling, new Promise((resolve) => setImmediate(() => resolve("blocked")))])
    expect(raced).toEqual({ ok: true })
    expect(isWatchingPersonSend(tabId)).toBe(false)
    ext.emitMessage(
      { action: "nestor.personSend.pressed", pressedAt: 1_700_000_002_000, origin: "https://ats.example" },
      { id: "ext-id", tab: { id: tabId }, frameId: 0 },
    )
    expect(ext.emitted).toHaveLength(1)
  } finally {
    stalled.resolve()
    await disabling
  }

  // Tab removal cleans up watched state.
  await ext.watch({ tabId, enabled: true })
  forgetPersonSendWatch(tabId)
  expect(isWatchingPersonSend(tabId)).toBe(false)
})

test("personSend.watch fails honestly when no frame of the tab could take the observer", async () => {
  const ext = setupExtension()
  const tabId = 77
  ext.executeScript.mockImplementationOnce(() =>
    Promise.reject(new Error("Cannot access contents of the page. Extension manifest must request permission to access the respective host.")),
  )
  ext.sendMessage.mockImplementationOnce(() =>
    Promise.reject(new Error("Could not establish connection. Receiving end does not exist.")),
  )

  await expect(ext.watch({ tabId, enabled: true })).rejects.toMatchObject({
    name: "CompanionError",
    code: "person_send_unavailable",
    message: expect.stringContaining("Cannot access contents of the page"),
  })
  expect(isWatchingPersonSend(tabId)).toBe(false)

  // The failed watch leaves no armed state behind: later frames of the tab are not injected.
  ext.executeScript.mockClear()
  ext.emitCommitted({ tabId, frameId: 3, url: "https://ats.example/iframe" })
  expect(ext.executeScript).not.toHaveBeenCalled()
})

test("personSend.watch is armed when at least one frame took the observer", async () => {
  const ext = setupExtension()

  // Injected into the main frame; no frame answered the switch-on message.
  ext.executeScript.mockImplementationOnce(() => Promise.resolve([{ frameId: 0, documentId: "doc-0", result: undefined }] as never))
  ext.sendMessage.mockImplementationOnce(() => Promise.reject(new Error("The message port closed before a response was received.")))
  await expect(ext.watch({ tabId: 81, enabled: true })).resolves.toEqual({ ok: true })
  expect(isWatchingPersonSend(81)).toBe(true)

  // Injection refused (the observer is already in the page from an earlier watch), but it accepted the switch-on.
  ext.executeScript.mockImplementationOnce(() => Promise.reject(new Error("Frame with ID 0 is showing error page")))
  ext.sendMessage.mockImplementationOnce(() => Promise.resolve())
  await expect(ext.watch({ tabId: 82, enabled: true })).resolves.toEqual({ ok: true })
  expect(isWatchingPersonSend(82)).toBe(true)
})

test("a frame that cannot take the observer after a navigation leaves the tab watched", async () => {
  const ext = setupExtension()
  const tabId = 90
  await ext.watch({ tabId, enabled: true })
  ext.executeScript.mockImplementationOnce(() => Promise.reject(new Error("Frame with ID 7 was removed.")))
  ext.sendMessage.mockClear()
  ext.emitCommitted({ tabId, frameId: 7, url: "about:blank" })
  await vi.waitFor(() =>
    expect(ext.sendMessage).toHaveBeenCalledWith(tabId, { action: "nestor.personSend.set", enabled: true }, { frameId: 7 }),
  )
  expect(isWatchingPersonSend(tabId)).toBe(true)
})

test("content person-send observer reports fast POST submit synchronously in capture phase and supports slotted Shadow DOM buttons", () => {
  const dom = new JSDOM(
    `<!doctype html>
    <form id="app-form" method="post" action="/apply">
      <input name="full_name" value="Alice">
      <button id="submit-btn" type="submit">Submit application</button>
    </form>
    <form id="login-form" method="post" action="/login">
      <input name="full_name" value="Alice">
      <input type="password" name="password" value="secret">
      <button id="login-btn" type="submit">Submit application</button>
    </form>
    <div id="shadow-form" role="form">
      <input name="first_name" value="Alice">
      <div id="spl-host">Submit application</div>
    </div>`,
    { url: "https://jobs.employer.test/apply" },
  )
  const { window } = dom
  vi.stubGlobal("getComputedStyle", window.getComputedStyle.bind(window))
  vi.stubGlobal("Element", window.Element)
  vi.stubGlobal("HTMLElement", window.HTMLElement)
  vi.stubGlobal("HTMLInputElement", window.HTMLInputElement)
  vi.stubGlobal("HTMLButtonElement", window.HTMLButtonElement)
  vi.stubGlobal("HTMLFormElement", window.HTMLFormElement)
  vi.stubGlobal("ShadowRoot", window.ShadowRoot)
  vi.stubGlobal("Text", window.Text)

  const splHost = window.document.getElementById("spl-host")!
  const splShadow = splHost.attachShadow({ mode: "open" })
  splShadow.innerHTML = '<button id="spl-inner" type="button"><slot></slot></button>'

  // Make password field visible in JSDOM (getClientRects is empty by default).
  const password = window.document.querySelector('input[type="password"]')!
  password.getClientRects = () => [{ width: 100, height: 20 } as DOMRect] as unknown as DOMRectList

  // JSDOM marks Event.isTrusted as non-configurable false; wrap document listeners
  // in the test harness so we can simulate trusted vs untrusted browser events
  // through real capture/bubble dispatch and ShadowRoot composedPath().
  let simulateTrusted = false
  const wrappedListeners = new WeakMap<EventListener, EventListener>()
  const origAdd = window.document.addEventListener.bind(window.document)
  const origRemove = window.document.removeEventListener.bind(window.document)
  window.document.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (!listener) return
    if (typeof listener !== "function") return origAdd(type, listener, options)
    const wrapped: EventListener = (event) => {
      const forwarded = simulateTrusted
        ? new Proxy(event, {
            get(target, prop) {
              if (prop === "isTrusted") return true
              const value = Reflect.get(target, prop, target)
              return typeof value === "function" ? value.bind(target) : value
            },
          })
        : event
      listener.call(window.document, forwarded)
    }
    wrappedListeners.set(listener, wrapped)
    return origAdd(type, wrapped, options)
  }) as typeof window.document.addEventListener
  window.document.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ) => {
    if (!listener) return
    const actual = typeof listener === "function" ? (wrappedListeners.get(listener) ?? listener) : listener
    return origRemove(type, actual, options)
  }) as typeof window.document.removeEventListener

  const dispatch = (target: EventTarget, event: Event, trusted: boolean) => {
    simulateTrusted = trusted
    try {
      target.dispatchEvent(event)
    } finally {
      simulateTrusted = false
    }
  }

  const presses: Array<{ pressedAt: number; origin: string }> = []
  const order: string[] = []
  let active = true
  const stop = installPersonSendObserver({
    doc: window.document,
    isActive: () => active,
    onPressed: (press) => {
      order.push("capture-observer")
      presses.push(press)
    },
  })

  try {
    // 1. Trusted click on Submit fires synchronously in capture phase BEFORE bubble/default submit,
    // and paired submit event does not double-report.
    const submitBtn = window.document.getElementById("submit-btn")!
    const form = window.document.getElementById("app-form")!
    submitBtn.addEventListener("click", () => order.push("bubble-click"))
    form.addEventListener("submit", (e) => {
      e.preventDefault()
      order.push("bubble-submit")
    })
    dispatch(submitBtn, new window.MouseEvent("click", { bubbles: true, composed: true }), true)
    expect(presses).toHaveLength(1)
    expect(presses[0]?.origin).toBe("https://jobs.employer.test")
    // Capture-phase observer fired BEFORE click bubble and native form submit, and
    // the automatic native submit triggered by clicking button[type=submit] did not double-report.
    expect(order).toEqual(["capture-observer", "bubble-click", "bubble-submit"])

    const pairedSubmit = new window.Event("submit", { bubbles: true, cancelable: true })
    Object.defineProperty(pairedSubmit, "submitter", { value: submitBtn })
    dispatch(form, pairedSubmit, true)
    // Deduplicated because click already reported the press.
    expect(presses).toHaveLength(1)

    // 2. Slotted Shadow DOM button (e.g. SmartRecruiters <spl-button>) triggers synchronously too.
    const splInner = splShadow.getElementById("spl-inner")!
    dispatch(splInner, new window.MouseEvent("click", { bubbles: true, composed: true }), true)
    expect(presses).toHaveLength(2)

    // 3. Password/sign-in form is rejected.
    const loginForm = window.document.getElementById("login-form")!
    loginForm.addEventListener("submit", (e) => e.preventDefault())
    const loginBtn = window.document.getElementById("login-btn")!
    dispatch(loginBtn, new window.MouseEvent("click", { bubbles: true, composed: true }), true)
    expect(presses).toHaveLength(2)

    // 4. Untrusted script click is ignored.
    dispatch(submitBtn, new window.MouseEvent("click", { bubbles: true, composed: true }), false)
    expect(presses).toHaveLength(2)

    // 5. Disabling active predicate ignores trusted presses.
    active = false
    dispatch(submitBtn, new window.MouseEvent("click", { bubbles: true, composed: true }), true)
    expect(presses).toHaveLength(2)
  } finally {
    stop()
    dom.window.close()
  }
})
