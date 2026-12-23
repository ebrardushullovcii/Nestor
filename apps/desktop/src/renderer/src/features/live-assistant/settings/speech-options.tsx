import type { LiveAssistantSettings } from "@nestor/contracts";
import {
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";

export function SpeechContext(props: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  const { speechContext } = props.settings;
  return (
    <SettingsSection
      title="Send what I say"
      detail="Live answers can also use your own words. Your voice never triggers an answer. Summaries always use the whole transcript."
    >
      <ToggleSetting
        label="Interviews"
        checked={speechContext.interviews}
        onChange={(interviews) => props.save({ speechContext: { interviews } })}
      />
      <ToggleSetting
        label="Other calls"
        checked={speechContext.general}
        onChange={(general) => props.save({ speechContext: { general } })}
      />
    </SettingsSection>
  );
}
