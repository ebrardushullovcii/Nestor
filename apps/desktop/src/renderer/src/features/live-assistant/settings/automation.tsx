import type { LiveAssistantSettings } from "@nestor/contracts";
import { PictureSettings } from "./picture-settings";
import {
  AI_REQUESTS,
  ChoiceSetting,
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";

const AFTER_CALL = [
  { value: "interviews", label: "Interviews" },
  { value: "every", label: "Every call" },
  { value: "off", label: "Only when I ask" },
] as const;

/** What runs without being asked. Everything here also has a button of its own. */
export function AutomationSettings(props: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  const { settings, save } = props;
  const { interviewTools, afterCall, autoRoles, autoCompare } = settings;
  const { ownSpeech } = settings;
  const own = typeof ownSpeech === "object" ? ownSpeech.interviews : ownSpeech;
  return (
    <SettingsSection
      title="Automation"
      detail="What Nestor does without being asked."
    >
      <ToggleSetting
        label="Interview reminders"
        hint="Two notifications for each interview: one 1 hour before, one 15 minutes before."
        checked={interviewTools.reminders}
        onChange={(reminders) => save({ interviewTools: { reminders } })}
      />
      <ChoiceSetting
        label="Write up calls"
        hint={
          "A summary when the call ends. After interviews also how you answered and what to practice." +
          (afterCall !== "interviews" || own
            ? ""
            : " This needs your own words, so it starts by itself only with “Send what I say” on.")
        }
        tags={[AI_REQUESTS]}
        value={afterCall}
        options={AFTER_CALL}
        onChange={(value) => void save({ afterCall: value })}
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
