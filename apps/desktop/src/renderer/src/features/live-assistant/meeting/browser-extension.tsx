import type { CompanionStatus } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { Problem } from "../shell/attempt";
import { SettingRow, SettingsSection } from "../settings/setting-fields";
import { companion, ExtensionSetup, startPairing } from "./extension-setup";
import { extensionState, type Extension } from "./use-extension";

function State({
  status,
  setUp,
}: {
  status: CompanionStatus;
  setUp: () => void;
}) {
  const { label, hint, action } = extensionState(status);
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
export function BrowserExtension(props: { extension: Extension }) {
  const { status, setStatus, attempt, problem } = props.extension;
  const [setting, setUp] = useState(false);
  if (!companion() || status?.extensionAvailable === false) return null;
  // Done, so a browser closed later shows that and not these steps again.
  if (setting && status && extensionState(status).connected) setUp(false);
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
