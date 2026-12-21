import type { LiveModelChoice, LiveModelSettings } from "@nestor/contracts";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "@renderer/components/ui/badge";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@renderer/components/ui/command";
import { Spinner } from "@renderer/components/ui/spinner";
import { MakerIcon } from "./maker-icon";
import { filterChoices, isNew, tokenCount } from "./model-choices";

function ChoiceRow(props: {
  item: LiveModelChoice;
  current: boolean;
  provider: boolean;
  choose: (item: LiveModelChoice) => void;
}) {
  const { item } = props;
  return (
    <CommandItem
      value={`${item.providerId}:${item.model}`}
      aria-current={props.current || undefined}
      onSelect={() => props.choose(item)}
    >
      <MakerIcon maker={item.maker} />
      <span className="min-w-0 truncate" title={item.model}>
        {item.label}
      </span>
      {props.current ? (
        <Check aria-hidden className="size-3.5 shrink-0 text-foreground" />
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
    </CommandItem>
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

/** Loading, failed, no match or nothing to pick: cmdk shows it only when no row is listed. */
function Note(props: { choices: ListProps["choices"]; failed: boolean }) {
  if (!props.choices && !props.failed)
    return (
      <CommandEmpty>
        <Spinner aria-hidden />
        Loading models…
      </CommandEmpty>
    );
  if (!props.choices)
    return (
      <CommandEmpty className="text-destructive">
        Models could not load.
      </CommandEmpty>
    );
  return (
    <CommandEmpty>
      {props.choices.length
        ? "No model matches."
        : "Use + to add a provider key and switch models."}
    </CommandEmpty>
  );
}

function Rows(props: ListProps) {
  if (!props.choices) return null;
  const list = filterChoices(props.choices, props.maker, props.query);
  const providers = new Set(props.choices.map((item) => item.provider)).size;
  return list.map((item) => (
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
  ));
}

/**
 * Search over the chosen maker's models (or all), newest first, retired ones
 * left out. We filter ourselves; cmdk only moves the highlight (Up, Down,
 * Enter picks).
 */
export function ModelList(
  props: ListProps & {
    setQuery: (query: string) => void;
    notice: ReactNode;
  },
) {
  return (
    <Command
      data-slot="model-list"
      label="Search models"
      shouldFilter={false}
      className="[grid-area:list]"
    >
      <CommandInput
        autoFocus
        aria-label="Search models"
        placeholder="Search models…"
        value={props.query}
        onValueChange={props.setQuery}
      />
      {props.notice ? <div className="shrink-0 p-1">{props.notice}</div> : null}
      <CommandList>
        <Note choices={props.choices} failed={props.failed} />
        <Rows {...props} />
      </CommandList>
    </Command>
  );
}
