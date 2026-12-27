import {
  LIVE_MIN_OPACITY,
  LIVE_TEXT_SIZE,
  type LiveAssistantSettings,
  type LiveAssistantStatus,
} from "@nestor/contracts";
import {
  PercentSlider,
  SettingRow,
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "../shared/setting-fields";
import { activeShortcut, shortcutText } from "../shared/shortcut-labels";

type Now = Pick<PopupSettingsProps, "settings" | "status">;

/** What only the keys can do then, with the keys as they are set. */
function stealthHint(now: Now) {
  const type = activeShortcut(now, "toggle_typing");
  const off = activeShortcut(now, "toggle_stealth");
  const ways = [
    ...(type ? [shortcutText(type) + " types to Nestor"] : []),
    off ? shortcutText(off) + " turns this off" : "this switch turns it off",
  ];
  return (
    "Use Nestor without leaving the page in front: clicks go through the popup to it, and it keeps the keyboard. In a call, " +
    ways.join(" and ") +
    "."
  );
}

interface PopupSettingsProps {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
  save: SaveSettings;
}

export function PopupSettings({ settings, status, save }: PopupSettingsProps) {
  const { popup } = settings;
  return (
    <SettingsSection
      title="Popup"
      detail="The small window with your answers in a call, and the notes you pin. Drag an edge to resize."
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
        hint={stealthHint({ settings, status })}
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
