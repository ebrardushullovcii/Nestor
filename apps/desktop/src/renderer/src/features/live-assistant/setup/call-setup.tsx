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
import { hearsMicrophone, soundAccess } from "../settings/privacy-access";
import { useDownloadInNotice } from "../settings/setup-needed";
import { SpeechModel } from "../settings/speech-model";
import { useLiveValue } from "../state/live-store";

export interface SetupProps {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
}

/** Without one chosen app it is everything that plays, not just the call. */
const callSound = (app: string | undefined, only: string) =>
  app ?? (only ? "the" : "all") + " sound on this computer";

/** What the call will hear, in one phrase, and whether that needs a look. */
export function useAudioLabel({ capture }: LiveAssistantSettings) {
  const { microphone, systemAudio, application } = capture;
  const kept = !!useLiveValue(soundAccess);
  const mine = useLiveValue(hearsMicrophone);
  if (!microphone && !systemAudio)
    return { text: "Audio is off", warning: true };
  const theirs = systemAudio && !kept;
  if (!mine && !theirs) return { text: "Hears nothing yet", warning: true };
  const only = microphone && systemAudio && mine !== theirs ? "only " : "";
  const sources = [
    mine && "your microphone",
    theirs && callSound(application?.label, only),
  ];
  const text = "Hears " + only + sources.filter(Boolean).join(" and ");
  return { text, warning: false };
}

export function SetupAudio({
  settings,
  status,
  save,
}: SetupProps & { save: SaveSettings }) {
  const { ready } = status.transcription;
  const above = useDownloadInNotice();
  return (
    <SettingsSection title="Audio">
      {/* Below the line, so it meets the one of the card beside it. */}
      <p className="pb-2 text-sm text-muted-foreground last:pb-0">
        {ready
          ? "Nothing is heard until you start the call or run a test."
          : "Nestor hears calls once its speech model is here. Without it you can still type questions."}
      </p>
      {ready ? (
        <AudioSources settings={settings} save={save} canTest />
      ) : above ? null : (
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
        label="Show the popup when a call starts"
        checked={settings.popup.showOnStart}
        onChange={(showOnStart) => save({ popup: { showOnStart } })}
      />
    </SettingsSection>
  );
}
