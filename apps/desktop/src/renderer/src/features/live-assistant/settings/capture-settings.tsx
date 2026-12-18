import type {
  LiveAssistantSettings,
  LiveAssistantStatus,
} from "@nestor/contracts";
import {
  permission,
  screenPermission,
  SettingsSection,
  TextSetting,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";
import { AdvancedSettings } from "./advanced-settings";

import { Microphones, CallApplications } from "./audio-devices";
import { AudioTest } from "./audio-test";
import { SpeechModel } from "./speech-options";

/** Kept visible before every call so the person knows which audio is shared. */
export function AudioSources({
  settings,
  save,
  canTest,
}: {
  settings: LiveAssistantSettings;
  canTest: boolean;
  save: SaveSettings;
}) {
  const { capture } = settings;
  return (
    <>
      <ToggleSetting
        label="Your microphone"
        hint="Include what you say in the transcript."
        tags={[permission("Microphone")]}
        checked={capture.microphone}
        onChange={(microphone) => save({ capture: { microphone } })}
      />
      {capture.microphone ? (
        <Microphones capture={capture} save={save} />
      ) : null}
      <ToggleSetting
        label="Call audio"
        hint={
          capture.application
            ? "Only " + capture.application.label + " will be transcribed."
            : "Includes sound from every app on this computer. Pause other playback before the call."
        }
        tags={screenPermission()}
        checked={capture.systemAudio}
        onChange={(systemAudio) => save({ capture: { systemAudio } })}
      />
      {capture.systemAudio ? (
        <CallApplications
          key={String(settings.questions.discoverMeetings)}
          capture={capture}
          save={save}
        />
      ) : null}
      {canTest ? (
        <AudioTest key={JSON.stringify(capture)} settings={settings} />
      ) : null}
    </>
  );
}

/** What is heard and how it becomes text. */
export function CaptureSettings(props: {
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
  active: boolean;
  save: SaveSettings;
}) {
  const { settings, status, save } = props;
  return (
    <>
      <SettingsSection title="Listening">
        <AudioSources
          settings={settings}
          save={save}
          canTest={!props.active && status.transcription.ready}
        />
      </SettingsSection>
      <SettingsSection
        title="Transcription"
        detail="English speech is turned into text on this computer. Only text goes to your AI provider."
      >
        <SpeechModel ready={status.transcription.ready} />
        <AdvancedSettings
          note={settings.interviewTools.vocabulary.trim() ? "1 set" : undefined}
        >
          <TextSetting
            multiline
            label="Custom spellings"
            hint="Fixes words the transcript gets wrong, such as names and technical terms. One per line, as heard = preferred spelling."
            placeholder={"kube control = kubectl\npost gres = PostgreSQL"}
            value={settings.interviewTools.vocabulary}
            onSave={(vocabulary) => save({ interviewTools: { vocabulary } })}
          />
        </AdvancedSettings>
      </SettingsSection>
    </>
  );
}
