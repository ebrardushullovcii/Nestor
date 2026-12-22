import type { CompanionStatus } from "@nestor/contracts";
import { useEffect, useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Problem, useAttempt } from "../shell/attempt";
import { SettingRow, SettingsSection } from "../settings/setting-fields";
import { companion, ExtensionSetup, startPairing } from "./extension-setup";

function useCompanion() {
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

function stateOf(status: CompanionStatus) {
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

function State({
  status,
  setUp,
}: {
  status: CompanionStatus;
  setUp: () => void;
}) {
  const { label, hint, action } = stateOf(status);
  return (
    <SettingRow label={label} hint={hint}>
      {action ? (
        <Button size="sm" variant="secondary" onClick={setUp}>
          {action}
        </Button>
      ) : null}
    </SettingRow>
  );
}

/** Do I need it, what does it add, and where do I get it. */
export function BrowserExtension() {
  const { status, setStatus, attempt, problem } = useCompanion();
  const [setting, setUp] = useState(false);
  if (!companion() || status?.extensionAvailable === false) return null;
  // Done, so a browser closed later shows that and not these steps again.
  if (setting && status && stateOf(status).connected) setUp(false);
  const begin = () =>
    void attempt(async () => {
      const next = await startPairing();
      if (next) setStatus(next);
      setUp(true);
    });
  return (
    <SettingsSection
      title="Browser extension"
      detail="Optional. Without it, Nestor takes pictures of the meeting window. With it, Nestor can also see a meeting in Chrome or Edge behind other tabs and windows, and hear only that tab."
    >
      {status && setting ? (
        <ExtensionSetup
          status={status}
          attempt={attempt}
          done={() => setUp(false)}
        />
      ) : status ? (
        <State status={status} setUp={begin} />
      ) : problem ? null : (
        <SettingRow label="Checking your browser…">{null}</SettingRow>
      )}
      <Problem text={problem} />
    </SettingsSection>
  );
}
