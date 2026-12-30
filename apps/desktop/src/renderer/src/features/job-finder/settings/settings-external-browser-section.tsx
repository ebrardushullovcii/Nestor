import {
  externalBrowserPreferenceOf,
  type JobFinderSettings,
  type UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";

import { companionBridge, ModePicker } from "./settings-external-browser-parts";

import {
  useBrowserConnection,
  useExternalBrowserMode,
} from "./use-browser-connection";
import { useBrowserProfileSelection } from "./use-browser-profile-selection";
import { useBrowserPairing } from "./use-browser-pairing";
import { usePairedBrowserActions } from "./use-paired-browser-actions";
import { BrowserConnectionSettings } from "./browser-connection-settings";
interface SettingsExternalBrowserSectionProps {
  onUpdateWorkspaceBehavior: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
  settings: JobFinderSettings;
}

export function SettingsExternalBrowserSection({
  onUpdateWorkspaceBehavior,
  settings,
}: SettingsExternalBrowserSectionProps) {
  const companion = companionBridge();
  const saved = externalBrowserPreferenceOf({
    externalBrowser: settings.externalBrowser ?? null,
  });

  const mode = useExternalBrowserMode(saved.mode, onUpdateWorkspaceBehavior);
  const connection = useBrowserConnection(companion);
  const profiles = useBrowserProfileSelection(saved, connection, mode.save);
  const pairing = useBrowserPairing(connection, profiles);
  const pairedActions = usePairedBrowserActions(
    connection,
    profiles,
    mode.save,
  );
  return (
    <div
      className="grid min-w-0 gap-3 border-t border-(--border) pt-3"
      data-settings-external-browser
    >
      <div className="grid min-w-0 max-w-[70ch] gap-0.5">
        <h4 className="text-(length:--text-body) font-medium leading-5 text-foreground">
          Where searches and applications run
        </h4>
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          Connect a browser profile to use its existing sign-ins. Tabs open in a
          collapsed Nestor group by default. To use a separate window, open the
          Nestor Browser Companion extension’s settings.
        </p>
      </div>
      <ModePicker
        connected={profiles.paired.length > 0}
        onChange={(next) => void mode.chooseMode(next)}
        value={mode.mode}
      />
      {mode.modeFailed ? (
        <p
          className="text-(length:--text-small) leading-5 text-destructive"
          role="alert"
        >
          That choice was not saved. Pick it again.
        </p>
      ) : null}

      {!companion ? (
        <p className="max-w-[70ch] text-(length:--text-small) leading-5 text-foreground-soft">
          Connecting your own browser isn't available in this copy of Nestor
          yet.
        </p>
      ) : (
        <BrowserConnectionSettings
          connection={{ ...connection, companion }}
          profiles={profiles}
          pairingActions={pairing}
          pairedActions={pairedActions}
        />
      )}
    </div>
  );
}
