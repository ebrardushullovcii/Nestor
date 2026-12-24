import type {
  LiveAssistantSettings,
  LiveAssistantStatus,
} from "@nestor/contracts";
import { CardDescription } from "@renderer/components/ui/card";
import { QuestionMode } from "../session/question-mode";
import { AudioSources } from "../settings/capture-settings";
import {
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "../settings/setting-fields";
import { hearsMicrophone, soundAccess } from "../settings/privacy-access";
import { useDownloadInNotice } from "../settings/setup-needed";
import { SpeechModel } from "../settings/speech-model";
import { useLiveValue } from "../state/live-store";

export interface SetupProps {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
}

/** What the call will hear, in one phrase, and whether that needs a look. */
export function useAudioLabel({ capture }: LiveAssistantSettings) {
  const { microphone, systemAudio, application } = capture;
  const kept = !!useLiveValue(soundAccess);
  const mine = useLiveValue(hearsMicrophone);
  if (!microphone && !systemAudio)
    return { text: "Audio is off", warning: true };
  const call = systemAudio && !kept && (application?.label ?? "all call audio");
  const sources = [mine && "your microphone", call].filter(Boolean);
  if (!sources.length) return { text: "Hears nothing yet", warning: true };
  const only = microphone && systemAudio && sources.length === 1 ? "only " : "";
  return { text: "Hears " + only + sources.join(" and "), warning: false };
}

const DEAF =
  "Nestor hears calls once its speech model is here. Without it you can still type questions.";

export function SetupAudio({
  settings,
  status,
  save,
}: SetupProps & { save: SaveSettings }) {
  const { ready } = status.transcription;
  const above = useDownloadInNotice();
  return (
    <SettingsSection
      title="Audio"
      detail={
        ready
          ? "Nothing is heard until you start the call or run a test."
          : above
            ? null
            : DEAF
      }
    >
      {ready ? (
        <AudioSources settings={settings} save={save} canTest />
      ) : above ? (
        <CardDescription>{DEAF}</CardDescription>
      ) : (
        <SpeechModel ready={false} short />
      )}
    </SettingsSection>
  );
}

export function SetupAnswers({
  settings,
  save,
}: Pick<SetupProps, "settings"> & { save: SaveSettings }) {
  return (
    <SettingsSection title="Answers">
      <div className="grid gap-3 pb-3">
        <QuestionMode mode={settings.questions.mode} />
      </div>
      <ToggleSetting
        label="Show the popup when a call starts"
        checked={settings.popup.showOnStart}
        onChange={(showOnStart) => save({ popup: { showOnStart } })}
      />
    </SettingsSection>
  );
}
