import type { LiveHotkeyConflict } from "@nestor/contracts";
import {
  otherShortcuts,
  planHotkeys,
  type LiveAssistant,
} from "@nestor/live-assistant";
import type { SessionHotkeys } from "./session-hotkeys";
import { takenOnMac } from "./system-shortcuts";

/** The shortcuts that won't work on this computer, each with a free one to use instead. */
export async function findConflicts(
  core: LiveAssistant,
  hotkeys: Pick<SessionHotkeys, "refused">,
): Promise<LiveHotkeyConflict[]> {
  const { bindings, conflicts } = planHotkeys(core.getState().settings.hotkeys);
  // On Windows the call's key helper catches each shortcut before any other app does.
  const refused =
    process.platform === "win32"
      ? new Set<string>()
      : hotkeys.refused(bindings.map((item) => item.accelerator));
  const taken = await takenOnMac(bindings.map((item) => item.accelerator));
  const all: LiveHotkeyConflict[] = [...conflicts];
  for (const { action, accelerator } of bindings) {
    const reason =
      taken.get(accelerator) ??
      (refused.has(accelerator) ? "in_use" : undefined);
    if (reason) all.push({ action, accelerator, reason });
  }
  if (!all.length) return all;
  const used = new Set(bindings.map((item) => item.accelerator));
  const spare = otherShortcuts().filter((name) => !used.has(name));
  const busy = [hotkeys.refused(spare), await takenOnMac(spare)];
  const free = spare.filter((name) => !busy.some((names) => names.has(name)));
  return all.map((conflict) => {
    const alternative = free.shift();
    return alternative ? { ...conflict, alternative } : conflict;
  });
}
