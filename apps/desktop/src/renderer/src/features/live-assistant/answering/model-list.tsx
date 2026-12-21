import type { LiveModelChoice, LiveModelSettings } from "@nestor/contracts";
import { Check } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { Badge } from "@renderer/components/ui/badge";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/utils";
import { MakerIcon } from "./maker-icon";
import { filterChoices, isNew, tokenCount } from "./model-choices";
import { PICKER_ROW, paneNoteVariants } from "./model-styles";

/** Up and Down move between the search box and the rows; Enter in the box picks the first row. */
function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
  const area = event.currentTarget.closest("[data-slot=model-list]");
  const stops = [
    ...(area?.querySelectorAll<HTMLElement>("input, [role=list] button") ?? []),
  ];
  const at = stops.indexOf(document.activeElement as HTMLElement);
  if (event.key === "Enter") {
    if (at !== 0) return;
    event.preventDefault();
    stops[1]?.click();
    return;
  }
  event.preventDefault();
  const step = event.key === "ArrowDown" ? 1 : -1;
  stops[Math.min(Math.max(at + step, 0), stops.length - 1)]?.focus();
}

function ChoiceRow(props: {
  item: LiveModelChoice;
  current: boolean;
  provider: boolean;
  choose: (item: LiveModelChoice) => void;
}) {
  const { item } = props;
  return (
    <button
      type="button"
      aria-current={props.current || undefined}
      onClick={() => props.choose(item)}
      className={cn(PICKER_ROW, "w-full min-w-0")}
    >
      <MakerIcon maker={item.maker} />
      <span className="min-w-0 truncate text-sm" title={item.model}>
        {item.label}
      </span>
      {props.current ? (
        <Check aria-hidden className="size-3.5 shrink-0" />
      ) : null}
      {props.provider ? (
        <span className="min-w-0 shrink truncate text-xs text-muted-foreground">
          {item.provider}
        </span>
      ) : null}
      {isNew(item) ? <Badge>New</Badge> : null}
      {item.status === "beta" ? <Badge variant="status">Beta</Badge> : null}
      <span
        className="ms-auto shrink-0 text-xs tabular-nums text-muted-foreground"
        title={`Accepts ${item.contextWindowTokens.toLocaleString()} input tokens`}
      >
        {tokenCount(item.contextWindowTokens)}
      </span>
    </button>
  );
}

type ListProps = {
  choices: readonly LiveModelChoice[] | undefined;
  failed: boolean;
  maker: string | null;
  query: string;
  current: LiveModelSettings;
  choose: (item: LiveModelChoice) => void;
};

function note(text: string, tone?: "destructive") {
  return <p className={paneNoteVariants({ tone })}>{text}</p>;
}

function Rows(props: ListProps) {
  if (!props.choices)
    return props.failed
      ? note("Models could not load.", "destructive")
      : note("Loading models…");
  const list = filterChoices(props.choices, props.maker, props.query);
  if (!list.length)
    return note(
      props.choices.length
        ? "No model matches."
        : "Use + to add a provider key and switch models.",
    );
  const providers = new Set(props.choices.map((item) => item.provider)).size;
  return (
    <div role="list" className="flex flex-col gap-0.5">
      {list.map((item) => (
        <ChoiceRow
          key={`${item.providerId}:${item.model}`}
          item={item}
          provider={providers > 1}
          current={
            item.providerId === props.current.providerId &&
            item.model === props.current.model
          }
          choose={props.choose}
        />
      ))}
    </div>
  );
}

/** Search over the chosen maker's models (or all), newest first, retired ones left out. */
export function ModelList(
  props: ListProps & {
    setQuery: (query: string) => void;
    notice: ReactNode;
  },
) {
  return (
    <div
      data-slot="model-list"
      onKeyDown={moveFocus}
      className="flex min-h-0 min-w-0 flex-col [grid-area:list]"
    >
      <div className="flex h-12 shrink-0 items-center border-b border-border/70 px-2">
        <Input
          autoFocus
          aria-label="Search models"
          placeholder="Search models…"
          value={props.query}
          onChange={(event) => props.setQuery(event.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
        {props.notice}
        <Rows {...props} />
      </div>
    </div>
  );
}
