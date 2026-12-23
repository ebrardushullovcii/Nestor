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
        label="Hide from screen share"
        hint="Asks your computer to leave Nestor out of what you share. Some apps still show it, so check your share preview."
        checked={popup.hideFromScreenShare}
        onChange={(hideFromScreenShare) =>
          save({ popup: { hideFromScreenShare } })
        }
      />
      <ToggleSetting
        label="Show the popup when a call starts"
        checked={popup.showOnStart}
        onChange={(showOnStart) => save({ popup: { showOnStart } })}
      />
    </SettingsSection>
  );
}
