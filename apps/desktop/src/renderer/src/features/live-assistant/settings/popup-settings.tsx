import { DimOpacity } from "./dim-opacity";
import type { LiveAssistantSettings } from "@nestor/contracts";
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
      title="Call popups"
      detail="The live popup follows new answers. Use Pin to keep a fixed copy of an answer, brief or list of roles. Drag the header to move a window and its edges to resize it."
    >
      <ToggleSetting
        label="Show the live popup when a call starts"
        checked={popup.showOnStart}
        onChange={(showOnStart) => save({ popup: { showOnStart } })}
      />
      <SettingRow
        label="Dimmed opacity"
        hint="Applies to dimmed answers and pins. The window you focus stays fully opaque."
      >
        <DimOpacity
          value={popup.dimOpacity}
          save={(dimOpacity) => save({ popup: { dimOpacity } })}
        />
      </SettingRow>
      <ToggleSetting
        label="Dim after 10 seconds of inactivity"
        hint="Move the pointer over a popup or type in it to restore its brightness. For click-through, open Quick settings on the popup."
        checked={popup.autoDim}
        onChange={(autoDim) => save({ popup: { autoDim } })}
      />
      <ToggleSetting
        label="Group new pins in one window"
        hint="Drag notes to reorder them. Open any note in its own window to move it freely. Existing notes stay where they are."
        checked={popup.groupPins}
        onChange={(groupPins) => save({ popup: { groupPins } })}
      />
      <ToggleSetting
        label="Keep pins after the call"
        hint="Pinned windows stay open until you close them or close Nestor."
        checked={popup.keepPinsAfterCall}
        onChange={(keepPinsAfterCall) => save({ popup: { keepPinsAfterCall } })}
      />
      <ToggleSetting
        label="Keep all popups on top"
        checked={popup.alwaysOnTop}
        onChange={(alwaysOnTop) => save({ popup: { alwaysOnTop } })}
      />
      <ToggleSetting
        label="Request screen sharing protection"
        hint="Applies to Live Assistant and its popups. Some Mac sharing tools can still capture them. Share a single meeting or work window and check the preview."
        checked={popup.hideFromScreenShare}
        onChange={(hideFromScreenShare) =>
          save({ popup: { hideFromScreenShare } })
        }
      />
    </SettingsSection>
  );
}
