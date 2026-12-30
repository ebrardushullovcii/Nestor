import type { LiveAssistantSettings } from "@nestor/contracts";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { useState } from "react";
import { Problem, useAttempt } from "../shared/attempt";
import { ToggleSetting, type SaveSettings } from "../shared/setting-fields";
import { useLiveValue } from "../state/live-store";
import { PrivacyAccess } from "../readiness/privacy-access";

type Mode = LiveAssistantSettings["questions"]["mode"];

const choices = {
  automatic: {
    label: "Automatic",
    hint: "Answers spoken questions automatically.",
  },
  suggest: {
    label: "Ask first",
    hint: "Shows each question. You press Answer.",
  },
  manual: {
    label: "On demand",
    hint: "Press Answer now to use what they’ve said so far. Nestor keeps listening.",
  },
} satisfies Record<Mode, { label: string; hint: string }>;

export const answerModeName = (mode: Mode) => choices[mode].label;
export const answerModeHint = (mode: Mode) => choices[mode].hint;

/** The one answer mode, the same everywhere, for spoken and on-screen questions. */
export function QuestionMode(props: {
  mode: Mode;
  /** The line about it stands elsewhere. */
  bare?: boolean;
}) {
  const [error, setError] = useState(false);
  const sharesAudio = useLiveValue(
    (v) => !!v.session && !!v.voice && v.voice.input !== "transcript",
  );
  const select = (mode: Mode) => {
    setError(false);
    void window.nestor.liveAssistant
      .updateSettings({ questions: { mode } })
      .catch(() => setError(true));
  };
  return (
    <div className="grid min-w-0 gap-2">
      <SegmentedControl
        label="Answer mode"
        className="w-fit max-w-full overflow-x-auto"
        segmentClassName="focus-visible:-outline-offset-2"
        value={props.mode}
        options={(Object.keys(choices) as Mode[]).map((value) => ({
          value,
          label: choices[value].label,
        }))}
        onValueChange={select}
      />
      {props.bare ? null : (
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          {answerModeHint(props.mode)}
        </p>
      )}
      {sharesAudio ? (
        <p className="text-xs text-foreground-soft">
          Question audio is on. Automatic sends clips without asking.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          Couldn’t save the answer mode. Try again.
        </p>
      ) : null}
    </div>
  );
}

type Questions = LiveAssistantSettings["questions"];

export function pictureHint({ mode, screenQuestions }: Questions) {
  if (!screenQuestions) return "Off. Use the camera button instead.";
  if (mode === "automatic")
    return "Sends a meeting screenshot to your AI when they ask about the screen.";
  if (mode === "suggest")
    return "Review the meeting screenshot before you send a screen question.";
  return "Answer now includes a screenshot for screen questions.";
}

/** One saved choice across first use, setup, settings and both call windows. */
export function AutomaticScreenshots({
  questions,
  save,
  showAccess,
}: {
  questions: Questions;
  save: SaveSettings;
  showAccess?: boolean;
}) {
  return (
    <ToggleSetting
      label="Automatic screenshots"
      hint={pictureHint(questions)}
      footer={
        showAccess && questions.screenQuestions ? (
          <PrivacyAccess page="screen" pictures />
        ) : null
      }
      checked={questions.screenQuestions}
      onChange={(screenQuestions) => save({ questions: { screenQuestions } })}
    />
  );
}

export function CallAnswerSettings({ questions }: { questions: Questions }) {
  const { attempt, problem } = useAttempt();
  const save: SaveSettings = async (patch) => {
    await attempt(() => window.nestor.liveAssistant.updateSettings(patch));
  };
  return (
    <div className="grid min-w-0 gap-2">
      <QuestionMode mode={questions.mode} />
      <AutomaticScreenshots questions={questions} save={save} />
      <Problem text={problem} />
    </div>
  );
}
