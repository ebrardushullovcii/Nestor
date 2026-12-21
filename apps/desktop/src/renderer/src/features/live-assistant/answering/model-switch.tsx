import type {
  AiReasoningEffort,
  LiveModelChoice,
  LiveModelSettings,
} from "@nestor/contracts";
import { ChevronDown, TriangleAlert } from "lucide-react";
import { Popover } from "radix-ui";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { Alert, AlertDescription } from "@renderer/components/ui/alert";
import { useLiveValue } from "../state/live-store";
import { EffortLevels } from "./effort-levels";
import {
  EFFORT_LEVELS,
  modelLabel,
  replacementFor,
  useModelChoices,
} from "./model-choices";
import { ModelList } from "./model-list";
import { ModelRail } from "./model-rail";
import { ProviderDialog } from "./provider-dialog";

/** Logos, models and effort side by side as in T3 Code; under 28rem the effort goes below the list. */
const SURFACE = cn(
  POPOVER_SURFACE_CLASS,
  // Radix places the content's own wrapper, so the shared shell stays in flow.
  "static @container h-[min(24rem,var(--radix-popover-content-available-height))] w-[min(32rem,calc(100vw-1rem))] overflow-hidden",
);
const PANES =
  "grid h-full grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] [grid-template-areas:'rail_list'_'rail_effort'] @min-[28rem]:grid-cols-[auto_minmax(0,1fr)_10rem] @min-[28rem]:grid-rows-1 @min-[28rem]:[grid-template-areas:'rail_list_effort']";

/** The catalog decides where and in which format the model is called. */
function choose(item: LiveModelChoice) {
  void window.nestor.liveAssistant.updateSettings({
    answer: {
      providerId: item.providerId,
      model: item.model,
      apiMode: null,
      baseUrl: null,
    },
  });
}

function chooseEffort(reasoningEffort: AiReasoningEffort) {
  void window.nestor.liveAssistant.updateSettings({
    answer: { reasoningEffort },
  });
}

/** The saved model when the provider no longer serves it, and what to use instead. */
function retired(
  current: LiveModelSettings,
  choices: readonly LiveModelChoice[] | undefined,
) {
  const saved = choices?.find(
    (item) =>
      item.providerId === current.providerId && item.model === current.model,
  );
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
  current: LiveModelSettings;
  saved: LiveModelChoice | undefined;
  note: string | undefined;
}) {
  const effort = EFFORT_LEVELS.find(
    (level) => level.value === props.current.reasoningEffort,
  );
  return (
    <Popover.Trigger asChild>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="max-w-52 min-w-0 shrink-0 gap-1 px-1 text-xs font-medium text-foreground-soft"
        title={
          props.note ??
          "Answer model and effort. The whole call so far goes to the model you pick."
        }
      >
        {props.note ? (
          <TriangleAlert aria-hidden className="size-3 shrink-0 text-warning" />
        ) : null}
        <span className="truncate">
          {props.saved?.label ?? modelLabel(props.current.model)}
        </span>
        {props.saved?.reasoning !== false && effort ? (
          <span className="shrink-0 font-normal text-muted-foreground">
            {effort.label}
          </span>
        ) : null}
        <ChevronDown aria-hidden className="size-3 shrink-0" />
      </Button>
    </Popover.Trigger>
  );
}

/** Switch the answer model or its effort mid-call; the whole call so far goes to the new model. */
export function ModelSwitch() {
  const current = useLiveValue((view) => view.settings.answer);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [maker, setMaker] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const { choices, failed } = useModelChoices(open);
  if (!current) return null;
  const saved = choices?.find(
    (item) =>
      item.providerId === current.providerId && item.model === current.model,
  );
  const notice = retired(current, choices);
  const pick = (item: LiveModelChoice) => {
    setOpen(false);
    setQuery("");
    choose(item);
  };
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Trigger current={current} saved={saved} note={notice?.note} />
        <Popover.Portal>
          <Popover.Content
            data-slot="model-switch"
            aria-label="Answer model"
            side="top"
            align="start"
            sideOffset={4}
            collisionPadding={8}
            className={SURFACE}
          >
            <div className={PANES}>
              <ModelRail
                makers={[...new Set(choices?.map((item) => item.maker))]}
                maker={maker}
                pick={setMaker}
                addProvider={() => {
                  setOpen(false);
                  setAdding(true);
                }}
              />
              <ModelList
                choices={choices}
                failed={failed}
                maker={maker}
                query={query}
                setQuery={setQuery}
                current={current}
                choose={pick}
                notice={
                  notice ? <RetiredNotice notice={notice} pick={pick} /> : null
                }
              />
              <EffortLevels
                model={saved?.label ?? modelLabel(current.model)}
                reasoning={saved?.reasoning ?? true}
                value={current.reasoningEffort}
                pick={chooseEffort}
              />
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <ProviderDialog open={adding} onClose={() => setAdding(false)} />
    </>
  );
}
