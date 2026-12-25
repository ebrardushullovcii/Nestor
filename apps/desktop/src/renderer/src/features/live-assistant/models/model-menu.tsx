import { HintTip } from "@renderer/components/ui/tooltip";
import type {
  AiReasoningEffort,
  LiveModelChoice,
  LiveModelSettings,
} from "@nestor/contracts";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { Popover } from "radix-ui";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { Problem } from "../shell/attempt";
import { EffortLevels } from "./effort-levels";
import {
  EFFORT_LEVELS,
  modelLabel,
  replacementFor,
  type useModelChoices,
} from "./model-choices";
import { MakerIcon } from "./maker-icon";
import type { useModelActions } from "./use-model-actions";
import { ModelList } from "./model-list";
import { ModelRail } from "./model-rail";
import { openKeyWindow } from "./provider-dialog";

/** Logos, models and effort side by side as in T3 Code; under 28rem the effort goes below the list. */
const SURFACE = cn(
  POPOVER_SURFACE_CLASS,
  // Radix places the content's own wrapper, so the shared shell stays in flow.
  "static @container h-[min(24rem,var(--radix-popover-content-available-height))] w-[min(32rem,calc(100vw-1rem))] overflow-hidden",
);
/** With nothing to list there is no empty space for a list. */
const surface = (choices: readonly LiveModelChoice[] | undefined) =>
  cn(SURFACE, choices?.length === 0 && "h-auto");
const PANES =
  "grid h-full grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] [grid-template-areas:'rail_list'_'rail_effort'] @min-[28rem]:grid-cols-[auto_minmax(0,1fr)_10rem] @min-[28rem]:grid-rows-1 @min-[28rem]:[grid-template-areas:'rail_list_effort']";

const savedChoice = (
  current: LiveModelSettings,
  choices: readonly LiveModelChoice[] | undefined,
) =>
  choices?.find(
    (item) =>
      item.providerId === current.providerId && item.model === current.model,
  );

const effortsOf = (saved: LiveModelChoice | undefined) => ({
  reasoning: saved?.reasoning ?? true,
  accepted: saved?.efforts,
});

/** The saved model when the provider no longer serves it, and what to use instead. */
function retired(
  current: LiveModelSettings,
  choices: readonly LiveModelChoice[] | undefined,
) {
  const saved = savedChoice(current, choices);
  if (!choices || saved?.status !== "deprecated") return null;
  const instead = replacementFor(saved, choices);
  return {
    note: `${saved.label} is no longer served by ${saved.provider}.`,
    instead,
  };
}

function RetiredNotice(props: {
  notice: NonNullable<ReturnType<typeof retired>>;
  pick: (item: LiveModelChoice) => void;
}) {
  const { note, instead } = props.notice;
  return (
    <Alert variant="warning" size="compact">
      <AlertDescription>
        {note}
        {instead ? (
          <Button
            type="button"
            size="xs"
            variant="link"
            onClick={() => props.pick(instead)}
          >
            Use {instead.label}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function Trigger(props: {
  /** The model's name, or that none can answer yet. */
  label: string;
  maker: string;
  /** Null for a model that doesn't reason. */
  effort: AiReasoningEffort | null;
  note: string | undefined;
}) {
  const effort = EFFORT_LEVELS.find((level) => level.value === props.effort);
  return (
    <HintTip
      content={
        props.note ??
        "Answer model and effort. The whole call so far goes to the model you pick."
      }
      side="top"
    >
      <Popover.Trigger asChild>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="-ml-1 max-w-52 min-w-0 shrink gap-1 beside-left-out:not-first:ml-0 px-1 text-xs font-medium text-foreground-soft [&>span]:min-w-0"
        >
          {props.note ? (
            <TriangleAlert
              aria-hidden
              className="size-3 shrink-0 text-warning"
            />
          ) : null}
          {/* Its logo stands for it while a question that was left out needs the room. */}
          <MakerIcon
            maker={props.maker}
            className="hidden size-3.5 shrink-0 beside-left-out:block"
          />
          <span className="truncate beside-left-out:sr-only">
            {props.label}
          </span>
          {effort ? (
            <span className="shrink-0 font-normal text-muted-foreground beside-left-out:hidden">
              {effort.label}
            </span>
          ) : null}
          <ChevronDown aria-hidden className="size-3 shrink-0" />
        </Button>
      </Popover.Trigger>
    </HintTip>
  );
}

type Props = ReturnType<typeof useModelChoices> & {
  current: LiveModelSettings;
  /** Its company has a key, so it can be named as the model that answers. */
  ready: boolean;
  actions: ReturnType<typeof useModelActions>;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** What opens it, in place of the current model's name. */
  children?: ReactNode;
};

/** The models of every connected company, and the effort for the chosen one. */
export function ModelMenu(props: Props) {
  const { current, ready, choices } = props;
  const { choose, chooseEffort, problem } = props.actions;
  const [query, setQuery] = useState("");
  const [maker, setMaker] = useState<string | null>(null);
  const pick = async (item: LiveModelChoice) => {
    if (!(await choose(item))) return;
    props.setOpen(false);
    setQuery("");
  };
  const saved = savedChoice(current, choices);
  const label = ready ? modelLabel(current.model, choices) : "Choose a model";
  const efforts = effortsOf(saved);
  const notice = retired(current, choices);
  const addProvider = () => {
    props.setOpen(false);
    openKeyWindow();
  };
  return (
    <Popover.Root open={props.open} onOpenChange={props.setOpen}>
      {props.children ? (
        <Popover.Trigger asChild>{props.children}</Popover.Trigger>
      ) : (
        <Trigger
          label={label}
          maker={saved?.maker ?? ""}
          effort={ready && efforts.reasoning ? current.reasoningEffort : null}
          note={notice?.note}
        />
      )}
      <Popover.Portal>
        <Popover.Content
          data-slot="model-switch"
          aria-label="Answer model"
          side="top"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className={surface(choices)}
        >
          <div className={PANES}>
            <ModelRail
              makers={[...new Set(choices?.map((item) => item.maker))]}
              maker={maker}
              pick={setMaker}
              addProvider={addProvider}
            />
            <ModelList
              choices={choices}
              failed={props.failed}
              maker={maker}
              query={query}
              setQuery={setQuery}
              current={current}
              choose={(item) => void pick(item)}
              addProvider={addProvider}
              notice={
                problem ? (
                  <Problem text={problem} />
                ) : notice ? (
                  <RetiredNotice
                    notice={notice}
                    pick={(item) => void pick(item)}
                  />
                ) : null
              }
            />
            <EffortLevels
              model={ready ? label : null}
              {...efforts}
              value={current.reasoningEffort}
              pick={(level) => void chooseEffort(level)}
            />
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
