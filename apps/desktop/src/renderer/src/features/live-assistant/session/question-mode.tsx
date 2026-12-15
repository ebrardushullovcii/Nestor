import type { LiveAssistantSettings } from "@nestor/contracts";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";

type Mode = LiveAssistantSettings["questions"]["mode"];

const choices = {
  suggest: {
    label: "Suggest",
    hint: "Review, edit or dismiss each question before sending it.",
  },
  automatic: {
    label: "Automatic",
    hint: "Send everything they say to the AI after each pause, including statements.",
  },
  manual: {
    label: "Manual",
    hint: "Keep transcribing. Only answer when you ask.",
  },
} satisfies Record<Mode, { label: string; hint: string }>;

/** One saved choice across setup, the live controls, Settings and the popup. */
export function QuestionMode(props: { mode: Mode; showHint?: boolean }) {
  const [error, setError] = useState(false);
  const select = (mode: Mode) => {
    setError(false);
    void window.nestor.liveAssistant
      .updateSettings({ questions: { mode } })
      .catch(() => setError(true));
  };
  const choice = choices[props.mode];
  return (
    <div
      className={props.showHint ? "grid gap-2 pb-4 last:pb-0" : "grid gap-1"}
    >
      {props.showHint ? (
        <SegmentedControl
          label="Answer mode"
          className="w-fit max-w-full overflow-x-auto"
          segmentClassName="px-1.5"
          value={props.mode}
          options={(Object.keys(choices) as Mode[]).map((value) => ({
            value,
            label: choices[value].label,
            title: choices[value].hint,
          }))}
          onValueChange={select}
        />
      ) : (
        <Select value={props.mode} onValueChange={select}>
          <SelectTrigger
            size="sm"
            aria-label="Answer mode"
            title={choice.hint}
            className="w-fit"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {Object.entries(choices).map(([value, option]) => (
              <SelectItem key={value} value={value} title={option.hint}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {props.showHint ? (
        <p className="text-(length:--text-small) text-foreground-soft">
          {choice.hint}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          Couldn’t save mode.
        </p>
      ) : null}
    </div>
  );
}
