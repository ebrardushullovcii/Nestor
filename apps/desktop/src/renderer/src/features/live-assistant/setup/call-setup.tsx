import type {
  LiveAssistantSettings,
  LiveAssistantStatus,
} from "@nestor/contracts";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Button } from "@renderer/components/ui/button";
import { QuestionMode } from "../session/question-mode";
import { AudioSources } from "../settings/capture-settings";
import {
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "../settings/setting-fields";
import { SpeechModel } from "../settings/speech-options";
import type { LiveSettingsSection } from "@nestor/contracts";

export interface SetupProps {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
  configure: (id: LiveSettingsSection) => void;
}

/** What the call will hear, in one phrase, and whether that needs a look. */
export function audioLabel({
  settings,
  status,
}: Pick<SetupProps, "settings" | "status">) {
  const { microphone, systemAudio, application } = settings.capture;
  if (!status.transcription.ready)
    return { text: "Set up audio to listen", warning: true };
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
  status,
  save,
  configure,
}: SetupProps & { save: SaveSettings }) {
  const { ready, detail, label } = status.answer;
  return (
    <SettingsSection title="Answers" detail={ready ? label : null}>
      <div className="grid gap-3 pb-3">
        {!ready ? (
          <Alert variant="warning">
            <AlertDescription>
              {detail}
              <Button variant="link" onClick={() => configure("model")}>
                Set up an AI model
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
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
