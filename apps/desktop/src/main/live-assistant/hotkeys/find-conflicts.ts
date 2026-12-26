import type { LiveHotkeyConflict } from "@nestor/contracts";
import {
  otherShortcuts,
  planHotkeys,
  type LiveAssistant,
} from "@nestor/live-assistant";
import { systemPreferences } from "electron";
import type { SessionHotkeys } from "./session-hotkeys";
import { takenOnMac } from "./system-shortcuts";

/**
 * In a call the key helper catches Nestor's shortcuts before other apps: on
 * Windows always, on a Mac once Accessibility is allowed. Another app's then
 * only shares one.
 */
export const helperFirst = () =>
  process.platform === "win32" ||
  (process.platform === "darwin" &&
    systemPreferences.isTrustedAccessibilityClient(false));

/** The shortcuts that won't work on this computer, each with a free one to use instead, and the ones another app shares. */
export async function findConflicts(
  core: LiveAssistant,
  hotkeys: Pick<SessionHotkeys, "refused">,
): Promise<LiveHotkeyConflict[]> {
  const { bindings, conflicts } = planHotkeys(core.getState().settings.hotkeys);
  const refused = hotkeys.refused(bindings.map((item) => item.accelerator));
  const taken = await takenOnMac(bindings.map((item) => item.accelerator));
  const other = helperFirst() ? "shared" : "in_use";
  const all: LiveHotkeyConflict[] = [...conflicts];
  for (const { action, accelerator } of bindings) {
    const found = taken.get(accelerator);
    const reason =
      found === "system"
        ? found
        : found || refused.has(accelerator)
          ? other
          : undefined;
    if (reason) all.push({ action, accelerator, reason });
  }
  if (!all.some((item) => item.reason !== "shared")) return all;
  const used = new Set(bindings.map((item) => item.accelerator));
  const spare = otherShortcuts().filter((name) => !used.has(name));
  const busy = [hotkeys.refused(spare), await takenOnMac(spare)];
  const free = spare.filter((name) => !busy.some((names) => names.has(name)));
  return all.map((conflict) => {
    if (conflict.reason === "shared") return conflict;
    const alternative = free.shift();
    return alternative ? { ...conflict, alternative } : conflict;
  });
}
