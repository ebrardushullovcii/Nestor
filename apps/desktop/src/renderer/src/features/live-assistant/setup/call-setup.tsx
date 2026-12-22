import type {
  LiveAssistantSettings,
  LiveAssistantStatus,
} from "@nestor/contracts";
import { QuestionMode } from "../session/question-mode";
import { AudioSources } from "../settings/capture-settings";
import {
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "../settings/setting-fields";
import { SpeechModel } from "../settings/speech-options";

export interface SetupProps {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
}

/** What the call will hear, in one phrase, and whether that needs a look. */
export function audioLabel({ settings }: Pick<SetupProps, "settings">) {
  const { microphone, systemAudio, application } = settings.capture;
  const call = systemAudio ? (application?.label ?? "all call audio") : null;
  const sources = [microphone && "your microphone", call].filter(Boolean);
  return sources.length
    ? { text: "Hears " + sources.join(" and "), warning: false }
    : { text: "Audio is off", warning: true };
}

export function SetupAudio({
  settings,
  status,
  save,
}: SetupProps & { save: SaveSettings }) {
  const { ready } = status.transcription;
  return (
    <SettingsSection
      title="Audio"
      detail={
        ready
          ? "Nothing is heard until you start the call or run a test."
          : "Download the speech model to transcribe the call. Without it you can still type questions."
      }
    >
      {ready ? (
        <AudioSources settings={settings} save={save} canTest />
      ) : (
        <SpeechModel ready={false} />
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
        label="Show the popup when the call starts"
        checked={settings.popup.showOnStart}
        onChange={(showOnStart) => save({ popup: { showOnStart } })}
      />
    </SettingsSection>
  );
}
