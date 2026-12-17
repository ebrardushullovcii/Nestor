import type {
  LiveAssistantSettings,
  LiveAssistantStatus,
} from "@nestor/contracts";
import {
  SettingsSection,
  TextSetting,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";

import { Microphones, CallApplications } from "./audio-devices";
import { AudioTest } from "./audio-test";
import { SpeechOptions } from "./speech-options";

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
        <AudioTest
          key={JSON.stringify([capture, settings.transcription])}
          settings={settings}
        />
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
  const { capture } = settings;
  const engine = settings.transcription.engine;
  return (
    <>
      <SettingsSection title="Listening">
        <AudioSources
          settings={settings}
          save={save}
          canTest={!props.active && status.transcription.ready}
        />
        {!settings.transcription.streaming ? (
          <>
            <TextSetting
              label="Maximum clip length (seconds)"
              hint="Long speech is transcribed in parts. A pause can end a clip sooner."
              value={String(capture.chunkSeconds)}
              onSave={(value) =>
                save({ capture: { chunkSeconds: Number(value) } })
              }
            />
            <TextSetting
              label="Language"
              value={capture.language}
              onSave={(language) => save({ capture: { language } })}
            />
          </>
        ) : null}
      </SettingsSection>
      <SettingsSection
        title="Transcription"
        detail={
          status.transcription.ready
            ? `Using ${status.transcription.label}`
            : status.transcription.detail
        }
      >
        <SpeechOptions
          selected={
            settings.transcription.streaming
              ? settings.transcription.model
              : "command"
          }
          ready={status.transcription.ready}
        />
        {!settings.transcription.streaming ? (
          <>
            <TextSetting
              label="Command"
              hint="Leave blank to use the local default or detect Hex on macOS and Windows. Custom commands receive a WAV file at {audio}."
              placeholder="Automatic"
              value={engine.command}
              onSave={(command) =>
                save({ transcription: { engine: { ...engine, command } } })
              }
            />
            <TextSetting
              label="Timeout (ms)"
              value={String(engine.timeoutMs)}
              onSave={(value) =>
                save({
                  transcription: {
                    engine: { ...engine, timeoutMs: Number(value) },
                  },
                })
              }
            />
          </>
        ) : null}
      </SettingsSection>
    </>
  );
}
