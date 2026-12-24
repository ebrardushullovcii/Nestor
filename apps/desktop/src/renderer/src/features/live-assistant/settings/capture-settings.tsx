import type {
  LiveAssistantSettings,
  LiveAssistantStatus,
  LivePrivacyPage,
} from "@nestor/contracts";
import { useState } from "react";
import {
  SettingsSection,
  TextSetting,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";
import { AdvancedSettings } from "./advanced-settings";

import { Microphones, CallApplications } from "./audio-devices";
import { AudioTest } from "./audio-test";
import { PrivacyAccess } from "./privacy-access";
import { SpeechModel } from "./speech-model";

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
  const [tested, setTested] = useState<LivePrivacyPage | null>(null);
  const access = (page: LivePrivacyPage) =>
    page === tested ? null : <PrivacyAccess page={page} />;
  return (
    <>
      <ToggleSetting
        label="Your microphone"
        hint="Writes down what you say."
        footer={access("microphone")}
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
            ? "Only " + capture.application.label + " is heard."
            : "Every app on this computer is heard. Pause music and videos first."
        }
        footer={access("screen")}
        checked={capture.systemAudio}
        onChange={(systemAudio) => save({ capture: { systemAudio } })}
      />
      {capture.systemAudio ? (
        <CallApplications capture={capture} save={save} />
      ) : null}
      {canTest ? (
        <AudioTest
          key={JSON.stringify(capture)}
          settings={settings}
          names={setTested}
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
        detail="Turns English speech into text. Your voice and the call’s sound never leave this computer. Of what is said, your AI provider gets only the words."
      >
        <SpeechModel ready={status.transcription.ready} />
        <AdvancedSettings
          note={settings.interviewTools.vocabulary.trim() ? "1 set" : undefined}
        >
          <TextSetting
            multiline
            label="Custom spellings"
            hint="Fixes words the transcript gets wrong, such as names and technical terms. One per line, as heard = preferred spelling. Saves when you leave the field."
            placeholder={"kube control = kubectl\npost gres = PostgreSQL"}
            value={settings.interviewTools.vocabulary}
            onSave={(vocabulary) => save({ interviewTools: { vocabulary } })}
          />
        </AdvancedSettings>
      </SettingsSection>
    </>
  );
}
