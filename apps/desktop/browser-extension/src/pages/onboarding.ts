// Onboarding: find Nestor, take its pairing code (typed, pasted or from ?pair=), and confirm the connection.

import { bindCodeInput, byId, codeIsComplete, connectClient, describeState, linkedCode, renderStatusBadge, show } from "./client"
import type { CompanionStatus } from "../shared/state"

const client = connectClient()
const badge = byId("status-badge", HTMLElement)
const statusTitle = byId("status-title", HTMLElement)
const statusDetail = byId("status-detail", HTMLElement)
const pairSection = byId("pair-section", HTMLElement)
const doneSection = byId("done-section", HTMLElement)
const form = byId("pair-form", HTMLFormElement)
const input = byId("pair-code", HTMLInputElement)
const button = byId("pair-button", HTMLButtonElement)
const message = byId("pair-message", HTMLElement)
const browserName = byId("done-browser", HTMLElement)
const openSettings = byId("open-settings", HTMLButtonElement)

let pairing = false

bindCodeInput(input)

function setMessage(text: string, tone: "ok" | "error" | "info"): void {
  message.textContent = text
  message.dataset.tone = tone
  show(message, text.length > 0)
}

function render(status: CompanionStatus): void {
  renderStatusBadge(badge, status)
  const described = describeState(status)
  statusTitle.textContent = described.title
  statusDetail.textContent = described.detail
  const connected = status.state === "connected"
  show(pairSection, !connected)
  show(doneSection, connected)
  if (connected) browserName.textContent = status.browserName ?? status.detectedBrowser
  if (status.state === "waiting_to_pair" && !pairing && document.activeElement !== input) input.focus()
}

async function submit(code: string): Promise<void> {
  if (pairing) return
  if (!codeIsComplete(code)) {
    setMessage("Type the 8-character connection code Nestor shows, like K7QD-3MZP.", "error")
    return
  }
  pairing = true
  button.disabled = true
  button.textContent = "Connecting…"
  setMessage("Checking the code with Nestor…", "info")
  const result = await client.pair(code)
  pairing = false
  button.disabled = false
  button.textContent = "Connect"
  setMessage(result.message, result.ok ? "ok" : "error")
  if (result.ok) input.value = ""
}

form.addEventListener("submit", (event) => {
  event.preventDefault()
  void submit(input.value)
})

openSettings.addEventListener("click", () => {
  void chrome.runtime.openOptionsPage()
})

client.onStatus(render)

const linked = linkedCode()
if (linked) {
  input.value = linked
  void submit(linked)
}
