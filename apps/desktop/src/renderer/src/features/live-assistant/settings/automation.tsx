import type { LiveAssistantSettings } from "@nestor/contracts";
import {
  AI_REQUESTS,
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";
import { AdvancedSettings, turnedOn } from "./advanced-settings";

/** What runs without being asked. Everything here also has a button of its own. */
export function AutomationSettings(props: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  const { settings, save } = props;
  const { interviewTools, autoBrief, autoCompany, autoSummary } = settings;
  const { autoRoles, autoCompare, autoCompact } = settings;
  const roles = autoRoles || autoCompare;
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
        checked={autoSummary}
        onChange={(value) => save({ autoSummary: value })}
      />
      <ToggleSetting
        label="Summarize the job when a call starts"
        hint="The role and the company, for a quick look during the call."
        tags={[AI_REQUESTS]}
        checked={autoBrief || autoCompany}
        onChange={(value) => save({ autoBrief: value, autoCompany: value })}
      />
      <AdvancedSettings note={turnedOn([autoCompact, roles])}>
        <ToggleSetting
          label="Compact long calls"
          hint="Shortens the oldest part near the model’s limit, so nothing is left out."
          tags={[AI_REQUESTS]}
          checked={autoCompact}
          onChange={(value) => save({ autoCompact: value })}
        />
        <ToggleSetting
          label="Look up the company’s other roles"
          hint="Finds them when a call starts. Then your AI compares them with this job."
          tags={[AI_REQUESTS]}
          checked={roles}
          onChange={(value) => save({ autoRoles: value, autoCompare: value })}
        />
      </AdvancedSettings>
    </SettingsSection>
  );
}
