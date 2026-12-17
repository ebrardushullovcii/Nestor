import { Switch } from "@renderer/components/ui/switch";
import {
  LIVE_DEFAULT_PAUSE_MS,
  type LiveAssistantSettings,
} from "@nestor/contracts";

const pauses = [300, LIVE_DEFAULT_PAUSE_MS, 850, 1200];

function QuestionPause({
  value,
  onChange,
}: {
  value: number;
  onChange: (ms: number) => void;
}) {
  const choices = pauses.includes(value)
    ? pauses
    : [...pauses, value].sort((a, b) => a - b);
  return (
    <label
      className="flex items-center justify-between gap-1"
      title="Applies to the next phrase. Choose a custom delay in Settings → Questions. Answer now skips the wait."
    >
      Question pause
      <select
        aria-label="Question pause"
        className="min-w-0 rounded-md border border-(--surface-panel-border) bg-(--surface-panel) px-1 py-1"
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      >
        {choices.map((ms) => (
          <option key={ms} value={ms}>
            {ms} ms
          </option>
        ))}
      </select>
    </label>
  );
}

type Questions = LiveAssistantSettings["questions"];
export function QuestionTiming({
  questions,
  save,
}: {
  questions: Questions;
  save: (patch: Partial<Questions>) => void;
}) {
  return (
    <>
      <QuestionPause
        value={questions.waitForPauseMs}
        onChange={(waitForPauseMs) => save({ waitForPauseMs })}
      />
      <label className="flex items-center justify-between">
        Smart questions
        <Switch
          aria-label="Smart questions"
          checked={questions.smart}
          onCheckedChange={(smart) => save({ smart })}
        />
      </label>
      <p className="text-muted-foreground">
        Sends short speech excerpts to the Compaction or Chat model to filter
        questions. May use credits.
      </p>
    </>
  );
}
