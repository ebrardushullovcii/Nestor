import type { CompanionStatus } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { useAttempt } from "../shell/attempt";
import { companion } from "./extension-setup";

export type Extension = ReturnType<typeof useExtension>;

/** The browser extension as it is now, followed while the settings are open. */
export function useExtension() {
  const [status, setStatus] = useState<CompanionStatus>();
  const { attempt, problem } = useAttempt();
  useEffect(() => {
    const bridge = companion();
    if (!bridge) return;
    let open = true;
    const show = (next: CompanionStatus) => {
      if (open) setStatus(next);
    };
    void attempt(async () => show(await bridge.getStatus()));
    const stop = bridge.onStatusChanged(show);
    return () => {
      open = false;
      stop();
    };
    // Once, when the settings open.
  }, []);
  return { status, setStatus, attempt, problem };
}

export function extensionState(status: CompanionStatus) {
  const browser = status.pairedBrowsers.find(
    ({ id }) => id === status.pinnedBrowserId,
  );
  const name = browser?.name ?? "your browser";
  if (browser?.connected)
    return browser.updateRequired
      ? {
          label: "Needs a reload",
          hint: `Nestor was updated. Press the reload arrow on the Nestor card on ${name}’s Extensions page.`,
        }
      : {
          label: "Connected to " + name,
          hint: "Pictures come from the meeting tab. To see it from behind other tabs, click the Nestor icon on that tab once.",
          connected: true,
        };
  if (browser)
    return {
      label: "Not connected right now",
      hint: `Open ${name} and Nestor connects by itself. If it doesn’t, check on its Extensions page that Developer mode and Nestor are on.`,
      action: "Set it up again",
    };
  return {
    label: "Not set up",
    hint: "You do it once per browser profile. Job Finder may then use this browser too, when a site doesn’t work in its own. You can change that in Job Finder’s settings.",
    action: "Set it up",
  };
}
