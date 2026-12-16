// What this browser is called in Nestor: the label the person set, else the detected browser's name, plus the
// browser family and an optional profile label.

import type { BrowserFamily, BrowserIdentity } from "../shared/protocol"
import { decodeSettings, STORAGE, type CompanionSettings } from "../shared/state"

const FAMILY_NAMES: Record<BrowserFamily, string> = {
  chrome: "Google Chrome",
  edge: "Microsoft Edge",
  brave: "Brave",
  helium: "Helium",
  arc: "Arc",
  vivaldi: "Vivaldi",
  chromium: "Chromium",
}

let detected: BrowserFamily | undefined

/** The browser family from client hints; Brave hides its brand there, so it is asked directly. */
export async function detectFamily(): Promise<BrowserFamily> {
  if (detected) return detected
  const brands = (navigator.userAgentData?.brands ?? []).map((entry) => entry.brand.toLowerCase())
  const agent = navigator.userAgent.toLowerCase()
  let family: BrowserFamily = "chromium"
  if (navigator.brave && (await navigator.brave.isBrave().catch(() => false))) family = "brave"
  else if (brands.some((brand) => brand.includes("edge")) || agent.includes(" edg/")) family = "edge"
  else if (brands.some((brand) => brand.includes("brave"))) family = "brave"
  else if (brands.some((brand) => brand.includes("helium")) || agent.includes("helium")) family = "helium"
  else if (agent.includes("vivaldi")) family = "vivaldi"
  else if (brands.some((brand) => brand.includes("arc"))) family = "arc"
  else if (brands.some((brand) => brand === "google chrome")) family = "chrome"
  detected = family
  return family
}

export function familyName(family: BrowserFamily): string {
  return FAMILY_NAMES[family]
}

export async function readSettings(): Promise<CompanionSettings> {
  const stored = await chrome.storage.local.get(STORAGE.settings)
  return decodeSettings(stored[STORAGE.settings])
}

export async function browserIdentity(settings?: CompanionSettings): Promise<BrowserIdentity> {
  const current = settings ?? (await readSettings())
  const family = await detectFamily()
  return {
    browserName: current.browserLabel || familyName(family),
    browserFamily: family,
    ...(current.profileLabel ? { profileLabel: current.profileLabel } : {}),
  }
}
