import { OpacitySlider } from "./opacity-slider";
import {
  LIVE_MIN_OPACITY,
  type LiveAssistantSettings,
} from "@nestor/contracts";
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
      title="Popup"
      detail="The small window with your answers during a call, and the notes you pin from it."
    >
      <SettingRow
        label="Popup opacity"
        hint="Lower lets you see the meeting through all of it."
      >
        <OpacitySlider
          label="Popup opacity"
          value={popup.opacity}
          min={LIVE_MIN_OPACITY}
          save={(opacity) => save({ popup: { opacity } })}
        />
      </SettingRow>
      <ToggleSetting
        label="Always on top"
        hint="Stays above the meeting, also in full screen."
        checked={popup.alwaysOnTop}
        onChange={(alwaysOnTop) => save({ popup: { alwaysOnTop } })}
      />
      <ToggleSetting
        label="Hide from screen share"
        hint="Asks your computer to leave Nestor out of what you share. Some apps still show it, so check your share preview."
        checked={popup.hideFromScreenShare}
        onChange={(hideFromScreenShare) =>
          save({ popup: { hideFromScreenShare } })
        }
      />
      <AdvancedSettings note={turnedOn([popup.showOnStart, popup.autoDim])}>
        <ToggleSetting
          label="Show the popup when a call starts"
          checked={popup.showOnStart}
          onChange={(showOnStart) => save({ popup: { showOnStart } })}
        />
        <ToggleSetting
          label="Dim after 10 seconds without use"
          hint="Point at it to bring it back."
          checked={popup.autoDim}
          onChange={(autoDim) => save({ popup: { autoDim } })}
        />
        <SettingRow
          label="Dimmed opacity"
          hint="How faint it gets when dimmed, by itself or from the popup’s menu. Never stronger than the popup opacity."
        >
          <OpacitySlider
            label="Dimmed opacity"
            value={popup.dimOpacity}
            min={20}
            save={(dimOpacity) => save({ popup: { dimOpacity } })}
          />
        </SettingRow>
      </AdvancedSettings>
    </SettingsSection>
  );
}
