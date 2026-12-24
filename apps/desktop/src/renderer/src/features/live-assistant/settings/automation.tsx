import type { LiveAssistantSettings } from "@nestor/contracts";
import { PictureSettings } from "./picture-settings";
import {
  AI_REQUESTS,
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";

/** What runs without being asked. Everything here also has a button of its own. */
export function AutomationSettings(props: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  const { settings, save } = props;
  const { interviewTools, afterCall, autoRoles, autoCompare } = settings;
  return (
    <SettingsSection
      title="Automation"
      detail="What Nestor does without being asked."
    >
      <ToggleSetting
        label="Interview reminders"
        hint="A notification 1 hour and 15 minutes before each interview."
        checked={interviewTools.reminders}
        onChange={(reminders) => save({ interviewTools: { reminders } })}
      />
      <ToggleSetting
        label="Summarize after each call"
        hint="Notes, next steps and feedback on your replies."
        tags={[AI_REQUESTS]}
        checked={afterCall === "every"}
        onChange={(value) =>
          save({ afterCall: value ? "every" : "interviews" })
        }
      />
      <ToggleSetting
        label="Look up the company’s other roles"
        hint="Finds them when a call starts. Then your AI compares them with this job."
        tags={[AI_REQUESTS]}
        checked={autoRoles || autoCompare}
        onChange={(value) => save({ autoRoles: value, autoCompare: value })}
      />
      <PictureSettings keep={settings.keepPictures} save={save} />
    </SettingsSection>
  );
}
