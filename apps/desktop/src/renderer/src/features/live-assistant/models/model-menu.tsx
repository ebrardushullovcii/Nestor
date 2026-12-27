import type {
  AiReasoningEffort,
  LiveModelChoice,
  LiveModelSettings,
} from "@nestor/contracts";
import { ChevronDown, TriangleAlert, LayoutGrid, Plus } from "lucide-react";
import { Popover } from "radix-ui";
import { useState, type ReactNode } from "react";
import {
  HintTip,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@renderer/components/ui/toggle-group";
import { useBackToQuestion } from "../ask/cursor";
import { Problem } from "../shared/attempt";
import { EffortLevels } from "./effort-levels";
import {
  EFFORT_LEVELS,
  modelLabel,
  replacementFor,
  type useModelChoices,
  type useModelActions,
} from "./model-choices";
import { ModelList } from "./model-list";
import { openKeyWindow } from "./provider-dialog";
import { MakerIcon } from "./maker-icon";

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
          className="-ml-1 max-w-52 min-w-0 shrink gap-1 px-1 text-xs font-medium text-foreground-soft [&>span]:min-w-0"
        >
          {props.note ? (
            <TriangleAlert
              aria-hidden
              className="size-3 shrink-0 text-warning"
            />
          ) : null}
          <span className="truncate">{props.label}</span>
          {/* In a narrow popup it gives way to what is attached; the name stays. */}
          {effort ? (
            <span className="shrink-0 font-normal text-muted-foreground @max-[18rem]:group-has-[[data-attached]]/row:hidden">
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
  const backToQuestion = useBackToQuestion();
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
          {...backToQuestion}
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

/** The rail's value for "every maker"; a maker name never starts with a space. */
const ALL = " all";

function Tip(props: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{props.children}</TooltipTrigger>
      <TooltipContent side="left">{props.label}</TooltipContent>
    </Tooltip>
  );
}

function RailItem(props: {
  value: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <Tip label={props.label}>
      <ToggleGroupItem
        value={props.value}
        aria-label={props.label}
        // The raised tile alone says which one is chosen.
        className="after:hidden"
      >
        {props.children}
      </ToggleGroupItem>
    </Tip>
  );
}

/** Who makes the models, one logo each; All lists every model and + adds a key. */
function ModelRail(props: {
  makers: readonly string[];
  maker: string | null;
  pick: (maker: string | null) => void;
  addProvider: () => void;
}) {
  return (
    <div className="flex w-11 flex-col border-r border-border/70 bg-muted/30 [grid-area:rail]">
      <ToggleGroup
        type="single"
        orientation="vertical"
        variant="rail"
        size="square"
        spacing={1}
        role="radiogroup"
        aria-label="Model maker"
        value={props.maker ?? ALL}
        // Pressing the chosen logo again keeps it chosen.
        onValueChange={(value) => {
          if (value) props.pick(value === ALL ? null : value);
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1 [scrollbar-width:none]"
      >
        <RailItem value={ALL} label="All models">
          <LayoutGrid aria-hidden className="size-4" />
        </RailItem>
        <div aria-hidden className="mx-1 shrink-0 border-b border-border/70" />
        {props.makers.map((maker) => (
          <RailItem key={maker} value={maker} label={maker}>
            <MakerIcon maker={maker} className="size-5" />
          </RailItem>
        ))}
      </ToggleGroup>
      <div className="shrink-0 border-t border-border/70 p-1">
        {/* An action, not a filter, so it stays a plain button. */}
        <Tip label="Add a key">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Add a key"
            onClick={props.addProvider}
          >
            <Plus aria-hidden />
          </Button>
        </Tip>
      </div>
    </div>
  );
}
