import type { LiveAssistantSettings } from "@nestor/contracts";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { SpeechQuestion, sentUntilNow } from "../setup/speech-question";
import {
  SettingRow,
  TextSetting,
  ToggleSetting,
  type SaveSettings,
} from "../shared/setting-fields";

interface StyleProps {
  settings: LiveAssistantSettings;
  save: SaveSettings;
}

/** What live answers go by besides the call, whichever model writes them. */
export function StandingInstructions({ settings, save }: StyleProps) {
  return (
    <TextSetting
      label="Standing instructions"
      hint="How you want every answer, in any type of call."
      multiline
      value={settings.answer.instructions}
      placeholder="e.g. Keep answers under 60 words."
      onSave={(instructions) => save({ answer: { instructions } })}
    />
  );
}

export function OwnSpeech({ settings: { ownSpeech }, save }: StyleProps) {
  const [asking, ask] = useState(false);
  const label = "Send what I say";
  if (typeof ownSpeech !== "object")
    return (
      <ToggleSetting
        label={label}
        hint="Your AI also gets your own words, so answers fit what you already said. They never trigger an answer. Summaries always use the whole transcript."
        checked={ownSpeech}
        onChange={(send) => save({ ownSpeech: send })}
      />
    );
  return (
    <SettingRow
      layout="switch"
      label={label}
      hint={`Now: ${sentUntilNow(ownSpeech)}.`}
    >
      <Button size="sm" variant="soft" onClick={() => ask(true)}>
        Choose
      </Button>
      {asking ? (
        <SpeechQuestion
          earlier={ownSpeech}
          close={() => ask(false)}
          notNow={() => ask(false)}
          answer={(send) => {
            ask(false);
            void save({ ownSpeech: send });
          }}
        />
      ) : null}
    </SettingRow>
  );
}
