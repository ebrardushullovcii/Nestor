import { DimOpacity } from "./dim-opacity";
import type { LiveAssistantSettings } from "@nestor/contracts";
import {
  SettingRow,
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";
import { AdvancedSettings, turnedOn } from "./advanced-settings";

export function PopupSettings({
  popup,
  save,
}: {
  popup: LiveAssistantSettings["popup"];
  save: SaveSettings;
}) {
  return (
    <SettingsSection
      title="Call popups"
      detail="The live popup shows answers as they come in. Pin keeps a copy of an answer, brief or list of roles in its own window."
    >
      <ToggleSetting
        label="Show the live popup when a call starts"
        checked={popup.showOnStart}
        onChange={(showOnStart) => save({ popup: { showOnStart } })}
      />
      <ToggleSetting
        label="Keep all popups on top"
        hint="Popups stay above the meeting window, also when it is full screen."
        checked={popup.alwaysOnTop}
        onChange={(alwaysOnTop) => save({ popup: { alwaysOnTop } })}
      />
      <ToggleSetting
        label="Request screen sharing protection"
        hint="Asks the system to hide Nestor from screen shares. Some Mac sharing tools still capture it, so check your share preview."
        checked={popup.hideFromScreenShare}
        onChange={(hideFromScreenShare) =>
          save({ popup: { hideFromScreenShare } })
        }
      />
      <AdvancedSettings
        note={turnedOn([popup.autoDim, popup.keepPinsAfterCall])}
      >
        <ToggleSetting
          label="Dim after 10 seconds of inactivity"
          hint="Fades popups you aren’t using. Point at one or type in it to bring it back."
          checked={popup.autoDim}
          onChange={(autoDim) => save({ popup: { autoDim } })}
        />
        <SettingRow
          label="Dimmed opacity"
          hint="How faint dimmed answers and pins get. The window you’re using stays fully visible."
        >
          <DimOpacity
            value={popup.dimOpacity}
            save={(dimOpacity) => save({ popup: { dimOpacity } })}
          />
        </SettingRow>
        <ToggleSetting
          label="Group new pins in one window"
          hint="Stacks new pins together. You can still open any pin in its own window."
          checked={popup.groupPins}
          onChange={(groupPins) => save({ popup: { groupPins } })}
        />
        <ToggleSetting
          label="Keep pins after the call"
          hint="Pinned windows stay open until you close them."
          checked={popup.keepPinsAfterCall}
          onChange={(keepPinsAfterCall) =>
            save({ popup: { keepPinsAfterCall } })
          }
        />
      </AdvancedSettings>
    </SettingsSection>
  );
}
