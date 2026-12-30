import { InputPreference } from "../session/question-input";
import { LIVE_TAB_AUDIO } from "@nestor/contracts";
import type {
  LiveAssistantSettings,
  LiveAssistantStatus,
  LiveInterview,
} from "@nestor/contracts";
import { QuestionMode, AutomaticScreenshots } from "../session/question-mode";
import { AudioSources } from "../settings/capture-settings";
import {
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "../shared/setting-fields";
import { hearsMicrophone, soundAccess } from "../readiness/privacy-access";
import { useDownloadInNotice } from "../readiness/setup-needed";
import { SpeechModel } from "../readiness/speech-model";
import { useLiveValue } from "../state/live-store";

export interface SetupProps {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
}

/** Without one chosen app it is everything that plays, not just the call. */
const callSound = (app: string | undefined, only: string) =>
  app ?? (only ? "the" : "all") + " sound on this computer";

/** What the call will hear, in one phrase, and whether that needs a look. */
export function useAudioLabel(
  { capture }: LiveAssistantSettings,
  ready: boolean,
) {
  const { microphone, systemAudio } = capture;
  const kept = !!useLiveValue(soundAccess);
  const mine = !!useLiveValue(hearsMicrophone);
  if (!microphone && !systemAudio)
    return { text: "Audio is off", warning: false };
  if (!ready) return null;
  const theirs = systemAudio && !kept;
  if (!mine && !theirs) return { text: "Hears nothing yet", warning: true };
  return audioSummary(capture, mine, theirs);
}

function audioSummary(
  { microphone, systemAudio, application }: LiveAssistantSettings["capture"],
  mine: boolean,
  theirs: boolean,
) {
  if (theirs && application?.id === LIVE_TAB_AUDIO.id)
    return {
      text: mine
        ? "Microphone and browser tab · Tab audio needs the extension"
        : "Browser tab only · Tab audio needs the extension",
      warning: false,
    };
  const only = microphone && systemAudio && mine !== theirs ? "only " : "";
  const sources = [
    mine && "your microphone",
    theirs && callSound(application?.label, only),
  ];
  const text = "Audio · " + only + sources.filter(Boolean).join(" and ");
  return { text, warning: false };
}

export function SetupAudio({
  settings,
  status,
  save,
}: SetupProps & { save: SaveSettings }) {
  const { ready } = status.transcription;
  const above = useDownloadInNotice();
  const listening = settings.capture.microphone || settings.capture.systemAudio;
  return (
    <SettingsSection title="Audio">
      {/* Below the line, so it meets the one of the card beside it. */}
      <p className="pb-3 text-sm text-muted-foreground last:pb-0">
        {listening
          ? "Nothing is heard until you start the call or run a test."
          : "Type questions or attach pictures without turning on audio."}
      </p>
      <AudioSources settings={settings} save={save} canTest={ready} inSetup />
      {listening && !ready && !above ? <SpeechModel ready={false} /> : null}
    </SettingsSection>
  );
}

export function SetupAnswers({
  settings,
  save,
  interview,
}: Pick<SetupProps, "settings"> & {
  save: SaveSettings;
  interview?: LiveInterview | undefined;
}) {
  return (
    <SettingsSection title="Answers">
      <div className="grid gap-3 pb-3">
        <QuestionMode mode={settings.questions.mode} />
      </div>
      <InputPreference settings={settings} save={save} interview={interview} />
      <AutomaticScreenshots questions={settings.questions} save={save} />
      <ToggleSetting
        label="Show the popup when a call starts"
        checked={settings.popup.showOnStart}
        onChange={(showOnStart) => save({ popup: { showOnStart } })}
      />
    </SettingsSection>
  );
}
