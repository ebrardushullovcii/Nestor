import type { LiveAssistantSettings } from "@nestor/contracts";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { useState } from "react";

type Mode = LiveAssistantSettings["questions"]["mode"];

const choices = {
  automatic: {
    label: "Automatic",
    hint: "Answers their questions by itself.",
  },
  suggest: {
    label: "Ask first",
    hint: "Shows each question. You press Answer.",
  },
  manual: {
    label: "On demand",
    hint: "Only answers when you ask.",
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
  const select = (mode: Mode) => {
    setError(false);
    void window.nestor.liveAssistant
      .updateSettings({ questions: { mode } })
      .catch(() => setError(true));
  };
  return (
    <div className="grid gap-2">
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
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          Couldn’t save the answer mode. Try again.
        </p>
      ) : null}
    </div>
  );
}
