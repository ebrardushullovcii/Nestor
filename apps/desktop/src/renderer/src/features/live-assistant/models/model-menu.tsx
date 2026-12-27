import {
  getAiProviderPreset,
  type AiReasoningEffort,
  type LiveModelChoice,
  type LiveModelSettings,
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
import { useOpenSettings } from "../shared/open-settings";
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

const refusedBy = ({ providerId }: LiveModelSettings) =>
  (providerId === "custom"
    ? "Your AI provider"
    : getAiProviderPreset(providerId).label) + " refused your key.";

const effortsOf = (saved: LiveModelChoice | undefined) => ({
  reasoning: saved?.reasoning ?? true,
  accepted: saved?.efforts,
});

interface Notice {
  readonly note: string;
  /** To use in place of the saved model. */
  readonly instead?: LiveModelChoice | undefined;
  /** Another key puts it right. */
  readonly refused?: boolean;
}

/** Why the saved model can't answer: its company refused the key, or no longer serves it. */
function noticeOf(
  current: LiveModelSettings,
  refused: boolean,
  choices: readonly LiveModelChoice[] | undefined,
): Notice | null {
  if (refused) return { note: refusedBy(current), refused };
  const saved = savedChoice(current, choices);
  if (!choices || saved?.status !== "deprecated") return null;
  return {
    note: `${saved.label} is no longer served by ${saved.provider}.`,
    instead: replacementFor(saved, choices),
  };
}

function NoticeBar(props: {
  notice: Notice;
  current: LiveModelSettings;
  pick: (item: LiveModelChoice) => void;
  close: () => void;
}) {
  const { note, instead, refused } = props.notice;
  const openSettings = useOpenSettings();
  const changeKey = () => {
    props.close();
    // The key of an own address isn't among the companies'.
    if (props.current.providerId === "custom") openSettings("model");
    else openKeyWindow();
  };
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
        {refused ? (
          <Button type="button" size="xs" variant="link" onClick={changeKey}>
            Change key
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
          {effort ? (
            <span className="shrink-0 font-normal text-muted-foreground">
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
  /** Its company refused that key. */
  refused: boolean;
  actions: ReturnType<typeof useModelActions>;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** What opens it, in place of the current model's name. */
  children?: ReactNode;
};

/** The models of every connected company, and the effort for the chosen one. */
export function ModelMenu(props: Props) {
  const { current, ready, refused, choices } = props;
  const { choose, chooseEffort, problem } = props.actions;
  const backToQuestion = useBackToQuestion();
  const [query, setQuery] = useState("");
  const [maker, setMaker] = useState<string | null>(null);
  const close = () => props.setOpen(false);
  const pick = (item: LiveModelChoice) =>
    void choose(item).then((chosen) => {
      if (!chosen) return;
      close();
      setQuery("");
    });
  const saved = savedChoice(current, choices);
  const label = ready ? modelLabel(current.model, choices) : "Choose a model";
  const efforts = effortsOf(saved);
  const notice = noticeOf(current, refused, choices);
  const addProvider = () => {
    close();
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
              refused={refused}
              choose={pick}
              addProvider={addProvider}
              notice={
                problem ? (
                  <Problem text={problem} />
                ) : notice ? (
                  <NoticeBar {...{ notice, current, pick, close }} />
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
