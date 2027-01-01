import type { NeedsYouTask, NeedsYouTriageItem } from "@nestor/contracts";
import type { Dispatch, SetStateAction } from "react";
import { handoffText } from "../../shared/notices/handoff-text";
import { SelectBox } from "../workbench/cards/triage-card-frame";
import type { useWaitingApplication } from "../list/detail/use-waiting-application";

export function PageStepHeading({
  props,
  title,
  onlyFailures,
  task,
  record,
  promptExpanded,
  setPromptExpanded,
  waiting,
}: {
  props: {
    openInNestor: boolean | null;
    item: NeedsYouTriageItem;
    busy: boolean;
    selected: boolean;
    onSelect: (on: boolean) => void;
    onPark: () => void;
    onSkip: () => void;
    onResolved: () => void;
  };
  title: string;
  onlyFailures: boolean;
  task: NeedsYouTriageItem["task"];
  record: ReturnType<typeof useWaitingApplication>;
  promptExpanded: boolean;
  setPromptExpanded: Dispatch<SetStateAction<boolean>>;
  waiting:
    | NeedsYouTask["waitingFor"]
    | NeedsYouTriageItem["applications"][number];
}) {
  return (
    <div className="flex min-w-0 items-start gap-3">
      <SelectBox
        checked={props.selected}
        label={title}
        onChange={props.onSelect}
      />
      <div className="grid min-w-0 flex-1 gap-1">
        <h4 className="font-medium">{title}</h4>
        {!onlyFailures && task.prompt.trim()
          ? (() => {
              const text = handoffText(task.prompt, record);
              const clampable = text.length > 260;
              return (
                <div className="grid min-w-0 gap-1">
                  <p
                    className={`whitespace-pre-wrap break-words text-sm text-foreground-soft [overflow-wrap:anywhere]${clampable && !promptExpanded ? " line-clamp-3" : ""}`}
                  >
                    {text}
                  </p>
                  {clampable ? (
                    <div>
                      <button
                        aria-expanded={promptExpanded}
                        className="inline-flex min-h-6 items-center rounded-(--radius-small) text-xs font-medium text-foreground-soft underline decoration-current/40 underline-offset-2 hover:text-foreground focus-ring"
                        onClick={() => setPromptExpanded((open) => !open)}
                        type="button"
                      >
                        {promptExpanded
                          ? "Show less"
                          : "Show full instructions"}
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })()
          : null}
        {waiting ? (
          <p className="text-(length:--text-small) text-foreground-muted">
            {waiting.title} · {waiting.company}
            {props.item.waiting > 1 ? ` +${props.item.waiting - 1}` : ""}
          </p>
        ) : null}
      </div>
    </div>
  );
}
