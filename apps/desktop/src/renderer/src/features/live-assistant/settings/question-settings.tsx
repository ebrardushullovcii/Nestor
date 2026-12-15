import type { LiveAssistantSettings } from "@nestor/contracts";
import {
  SettingsSection,
  TextSetting,
  type SaveSettings,
} from "./setting-fields";

import { QuestionMode } from "../session/question-mode";

/** What happens when the other side finishes saying something. */
export function QuestionSettings(props: {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}) {
  const { questions } = props.settings;
  const save = (patch: Partial<LiveAssistantSettings["questions"]>) =>
    props.save({ questions: patch });
  return (
    <SettingsSection title="Questions">
      <QuestionMode mode={questions.mode} showHint />
      <TextSetting
        label="Pause before sending or suggesting (ms)"
        hint="Default is 850 ms. Increase it if someone pauses mid-sentence. Range 200–30,000 ms."
        value={String(questions.waitForPauseMs)}
        onSave={(value) => save({ waitForPauseMs: Number(value) })}
      />
      <TextSetting
        label="Suggestions to keep"
        hint="Older ones drop off; the newest is always on top."
        value={String(questions.maxSuggestions)}
        onSave={(value) => save({ maxSuggestions: Number(value) })}
      />
    </SettingsSection>
  );
}
