import type {
  LiveAssistantSettings,
  LiveInterview,
  LiveQuestionInput,
} from "@nestor/contracts";
import {
  ToggleSetting,
  ChoiceSetting,
  type SaveSettings,
} from "../shared/setting-fields";
import { useLiveValue } from "../state/live-store";
import { answerRoute } from "../models/answer-route";

export const INPUTS = [
  { value: "transcript", label: "Transcript" },
  { value: "audio", label: "Original audio" },
  { value: "both", label: "Audio + transcript" },
] as const;

export const BUFFER_LABEL = "Keep last minute on device";

export const audioModelHint =
  "Choose GPT-6.3 Astra on a connection that supports Responses for audio. Other models use the transcript.";

export function sharingNote(settings: LiveAssistantSettings) {
  const source = settings.capture.application?.label ?? "all computer sound";
  const how =
    settings.questions.mode === "automatic"
      ? "automatically"
      : settings.questions.mode === "suggest"
        ? "when you accept a question"
        : "when you ask for an answer";
  return (
    "With audio on, your AI gets clips from " +
    source +
    " " +
    how +
    ". Get everyone’s permission."
  );
}

export function InputPreference({
  settings,
  save,
  interview,
}: {
  settings: LiveAssistantSettings;
  interview?: LiveInterview | undefined;
  save: SaveSettings;
}) {
  const active = useLiveValue((view) => !!view.session);
  const supported = useLiveValue(
    (view) =>
      answerRoute(view.status, interview ?? view.session?.interview).audioInput,
  );
  const hint = active
    ? "Use the waveform in chat to change this call."
    : !supported
      ? audioModelHint
      : settings.questions.input === "transcript"
        ? "Send the words transcribed on this device."
        : "Confirm sharing at the start of each call. Captions stay on.";
  return (
    <>
      <ChoiceSetting<LiveQuestionInput>
        label={active ? "Question input for new calls" : "Question input"}
        value={settings.questions.input}
        options={INPUTS}
        hint={hint}
        onChange={(input) => void save({ questions: { input } })}
      />
      {settings.questions.input === "transcript" &&
      (supported || settings.questions.keepRecentAudio) ? (
        <ToggleSetting
          label={BUFFER_LABEL}
          checked={settings.questions.keepRecentAudio}
          hint="Keep recent call audio in memory to attach later. Only clips you choose are sent. Clears on pause or end."
          onChange={(keepRecentAudio) =>
            save({ questions: { keepRecentAudio } })
          }
        />
      ) : null}
    </>
  );
}
