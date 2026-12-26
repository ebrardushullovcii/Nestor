import { PercentSlider } from "./percent-slider";
import {
  LIVE_MIN_OPACITY,
  LIVE_TEXT_SIZE,
  type LiveAssistantSettings,
} from "@nestor/contracts";
import {
  SettingRow,
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";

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
        layout="below"
        label="Popup opacity"
        hint="Lower lets you see the meeting through all of it."
      >
        <PercentSlider
          label="Popup opacity"
          value={popup.opacity}
          min={LIVE_MIN_OPACITY}
          save={(opacity) => save({ popup: { opacity } })}
        />
      </SettingRow>
      <SettingRow
        layout="below"
        label="Popup text size"
        hint="For what you read and type, also in pinned notes."
      >
        <PercentSlider
          label="Popup text size"
          value={popup.textSize}
          {...LIVE_TEXT_SIZE}
          save={(textSize) => save({ popup: { textSize } })}
        />
      </SettingRow>
      <ToggleSetting
        label="Hide from screen share"
        hint="Asks your computer to leave Nestor out of what you share. Some apps still show it, so check your share preview."
        checked={popup.hideFromScreenShare}
        onChange={(hideFromScreenShare) =>
          save({ popup: { hideFromScreenShare } })
        }
      />
      <ToggleSetting
        label="Stealth"
        hint="The meeting’s page can’t tell Nestor is there: clicks and the mouse go through the popup, and it never takes the keyboard. Use the shortcuts, also to turn this off."
        checked={popup.stealth}
        onChange={(stealth) => save({ popup: { stealth } })}
      />
      <ToggleSetting
        label="Show the popup when a call starts"
        checked={popup.showOnStart}
        onChange={(showOnStart) => save({ popup: { showOnStart } })}
      />
    </SettingsSection>
  );
}
