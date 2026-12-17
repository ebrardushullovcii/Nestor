// The in-page handoff card for Nestor's tabs. It appears only while Nestor waits for the person (pageStatus.set with
// state "waiting"): a sign-in, a verification code, a step only they can take. Their real click on Continue
// (event.isTrusted) hands the page back to Nestor.
//
// The page must not be able to tell Nestor works in the tab, nor fake the person's answer. So the script lives in the
// extension's isolated world and adds nothing to the page's DOM while Nestor merely runs; when it waits, the card sits
// in a closed shadow root on an anonymous host in the top layer, and is put back if the page removes or hides it.
// The background injects this classic script on demand, again after each navigation of a waiting tab.

import { installPersonSendObserver } from "./person-send-observer"

type PageStatus = { state: "running" | "waiting"; label: string; detail?: string; actionLabel?: string }
type Loaded = { __nestorCompanionPageStatus?: true }
type WatchState = "unknown" | "enabled" | "disabled"

const isTopFrame = (() => {
  try {
    return window === window.top
  } catch {
    return false
  }
})()

let current: PageStatus | undefined
let continuing = false
let watchPersonSend: WatchState = "unknown"
let host: HTMLElement | undefined
let root: ShadowRoot | undefined
let observer: MutationObserver | undefined

function decodeStatus(value: unknown): PageStatus | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as Record<string, unknown>
  if ((record.state !== "running" && record.state !== "waiting") || typeof record.label !== "string") return undefined
  return {
    state: record.state,
    label: record.label.slice(0, 200),
    ...(typeof record.detail === "string" && record.detail ? { detail: record.detail.slice(0, 1000) } : {}),
    ...(typeof record.actionLabel === "string" && record.actionLabel ? { actionLabel: record.actionLabel.slice(0, 60) } : {}),
  }
}

function apply(status: PageStatus | undefined): void {
  if (!isTopFrame) return
  current = status
  continuing = false
  render()
}

if (!(globalThis as Loaded).__nestorCompanionPageStatus) {
  ;(globalThis as Loaded).__nestorCompanionPageStatus = true
  installPersonSendObserver({
    isActive: () => watchPersonSend !== "disabled",
    onPressed: ({ pressedAt, origin }) => {
      void chrome.runtime
        .sendMessage({ action: "nestor.personSend.pressed", pressedAt, origin })
        .catch(() => undefined)
    },
  })
  chrome.runtime.onMessage.addListener((message: unknown) => {
    if (typeof message !== "object" || message === null) return undefined
    const record = message as Record<string, unknown>
    if (record.action === "nestor.pageStatus.clear") apply(undefined)
    else if (record.action === "nestor.pageStatus.set") apply(decodeStatus(record.status))
    else if (record.action === "nestor.personSend.set" && typeof record.enabled === "boolean")
      watchPersonSend = record.enabled ? "enabled" : "disabled"
    return undefined
  })
  void chrome.runtime
    .sendMessage({ action: isTopFrame ? "nestor.pageStatus.ready" : "nestor.personSend.ready" })
    .then((reply: unknown) => {
      if (typeof reply !== "object" || reply === null) return
      const record = reply as Record<string, unknown>
      if (isTopFrame) apply(decodeStatus(record.status))
      if (typeof record.watchPersonSend === "boolean")
        watchPersonSend = record.watchPersonSend ? "enabled" : "disabled"
    })
    .catch(() => undefined)
}

function render(): void {
  if (current?.state !== "waiting") return removeHost()
  if (!document.documentElement) return
  const shadow = root ?? create()
  text(shadow, "title", current.label || "Nestor needs you")
  text(shadow, "detail", current.detail ?? "Finish this step on the page, then continue.")
  text(shadow, "origin", pageOrigin())
  const button = shadow.getElementById("continue")
  if (button instanceof HTMLButtonElement) {
    button.disabled = continuing
    button.textContent = continuing ? "Handing back…" : (current.actionLabel ?? "Continue")
  }
  raise()
  observer ??= new MutationObserver(() => {
    if (current?.state === "waiting" && (!host?.isConnected || host.getAttributeNames().some((name) => name !== "popover"))) raise()
  })
  observer.observe(document.documentElement, { childList: true })
  if (host) observer.observe(host, { attributes: true })
}

function text(shadow: ShadowRoot, id: string, value: string): void {
  const element = shadow.getElementById(id)
  if (element) element.textContent = value
}

function pageOrigin(): string {
  const origin = location.origin
  return origin && origin !== "null" ? origin : "This page"
}

/** Puts the host back in the document and on top, dropping attributes the page may have set on it. */
function raise(): void {
  if (!host || !document.documentElement) return
  for (const name of host.getAttributeNames()) if (name !== "popover") host.removeAttribute(name)
  if (host.getAttribute("popover") !== "manual") host.setAttribute("popover", "manual")
  if (!host.isConnected) document.documentElement.append(host)
  try {
    if (!host.matches(":popover-open")) host.showPopover()
  } catch {
    // A modal dialog can refuse it; the host still shows above the page.
  }
}

function create(): ShadowRoot {
  host = document.createElement("div")
  host.setAttribute("popover", "manual")
  root = host.attachShadow({ mode: "closed" })
  root.innerHTML = `<style>${STYLE}</style>
    <div id="card" role="dialog" aria-labelledby="title" aria-describedby="detail">
      <div id="head"><span id="dot"></span><span id="eyebrow">Your turn</span><span id="brand">${MARK}Nestor</span></div>
      <p id="title"></p>
      <p id="origin"></p>
      <p id="detail"></p>
      <div id="actions"><button id="continue" type="button">Continue</button></div>
    </div>`
  root.getElementById("continue")?.addEventListener("click", (event) => {
    // Page scripts can't reach the closed root, and only the person's own click counts.
    if (!event.isTrusted || continuing || current?.state !== "waiting") return
    continuing = true
    render()
    void chrome.runtime.sendMessage({ action: "nestor.pageStatus.continue" }).catch(() => {
      continuing = false
      render()
    })
  })
  // The page can close the popover; open it again while Nestor waits.
  host.addEventListener("toggle", () => {
    if (current?.state === "waiting") queueMicrotask(raise)
  })
  return root
}

function removeHost(): void {
  observer?.disconnect()
  observer = undefined
  host?.remove()
  host = undefined
  root = undefined
}

const MARK = `<svg class="mark" viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><ellipse cx="8.6" cy="12.2" rx="3.4" ry="1.5" fill="currentColor"/><ellipse cx="9.2" cy="8.6" rx="2.6" ry="1.2" fill="#3E5979"/><ellipse cx="9.4" cy="5.6" rx="1.8" ry=".9" fill="#839889"/></svg>`

// System fonts only: a page's @font-face rules apply inside the shadow root too.
const STYLE = `
  :host { all: initial !important; display: block !important; position: fixed !important; inset: auto 16px 16px auto !important;
    width: max-content !important; height: auto !important; max-width: calc(100vw - 32px) !important; margin: 0 !important;
    padding: 0 !important; border: 0 !important; background: transparent !important; overflow: visible !important;
    z-index: 2147483647 !important; pointer-events: none !important; }
  * { box-sizing: border-box; }
  #card { --bg: #ffffff; --fg: #20262d; --muted: #59636e; --faint: #8a939c; --ring: rgba(32,38,45,.12); --accent: #3e5979;
    --button: #20262d; --button-fg: #ffffff; --button-hover: #000000;
    position: relative; width: 340px; max-width: calc(100vw - 32px); padding: 14px 14px 12px 16px; border-radius: 14px;
    background: var(--bg); color: var(--fg); pointer-events: auto; user-select: text; text-align: left;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased;
    box-shadow: 0 0 0 1px var(--ring), 0 18px 44px rgba(0,0,0,.18); animation: enter .22s cubic-bezier(.2,.8,.2,1) both; }
  #head { display: flex; align-items: center; gap: 8px; height: 18px; }
  #dot { flex: none; width: 7px; height: 7px; border-radius: 999px; background: var(--accent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 24%, transparent); }
  #eyebrow { font-size: 11.5px; font-weight: 600; letter-spacing: .02em; text-transform: uppercase; color: var(--accent); }
  #brand { margin-left: auto; display: inline-flex; align-items: center; gap: 5px; color: var(--faint); font-size: 11.5px; font-weight: 500; }
  #title { margin: 8px 0 0; font-size: 14px; font-weight: 600; line-height: 20px; overflow-wrap: anywhere; }
  #origin { margin: 2px 0 0; color: var(--muted); font-size: 12px; line-height: 17px; overflow-wrap: anywhere; }
  #detail { margin: 8px 0 12px; color: var(--muted); font-size: 13px; line-height: 19px; overflow-wrap: anywhere; }
  #actions { display: flex; justify-content: flex-end; }
  #continue { all: unset; box-sizing: border-box; cursor: pointer; height: 30px; padding: 0 14px; border-radius: 8px;
    background: var(--button); color: var(--button-fg); font-family: inherit; font-size: 13px; font-weight: 600; line-height: 30px; }
  #continue:hover { background: var(--button-hover); }
  #continue:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  #continue:disabled { cursor: default; opacity: .6; }
  @media (prefers-color-scheme: dark) {
    #card { --bg: #1b2026; --fg: #eef1f4; --muted: #b3bcc5; --faint: #7f8a95; --ring: rgba(255,255,255,.1); --accent: #91acc9;
      --button: #eef1f4; --button-fg: #1b2026; --button-hover: #ffffff; box-shadow: 0 0 0 1px var(--ring), 0 18px 44px rgba(0,0,0,.4); }
  }
  @keyframes enter { from { opacity: 0; transform: translateY(6px) scale(.98); } }
  @media (prefers-reduced-motion: reduce) { #card { animation: none !important; } }
`

// A module for the type checker; esbuild bundles it as a classic script.
export {}
