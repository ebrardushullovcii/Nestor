import { HintTip } from "@renderer/components/ui/tooltip";
import type { LiveModelChoice, LiveModelSettings } from "@nestor/contracts";
import { Check, Plus, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Badge } from "@renderer/components/ui/badge";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@renderer/components/ui/command";
import { Spinner } from "@renderer/components/ui/spinner";
import { MakerIcon } from "./maker-icon";
import {
  filterChoices,
  isNew,
  isRecommended,
  tokenCount,
} from "./model-choices";

const rowId = ({
  providerId,
  model,
}: Pick<LiveModelSettings, "providerId" | "model">) => providerId + ":" + model;

/** How much of a call fits in one request; a word takes about 1.3 tokens. */
function reads({ contextWindowTokens: tokens }: LiveModelChoice) {
  const words = Number((tokens * 0.75).toPrecision(1)).toLocaleString();
  return `Reads about ${words} words at once (${tokenCount(tokens)} tokens)`;
}

function ChoiceRow(props: {
  item: LiveModelChoice;
  current: boolean;
  /** The company refused its key. */
  refused: boolean;
  provider: boolean;
  choose: (item: LiveModelChoice) => void;
}) {
  const { item } = props;
  return (
    <CommandItem
      value={rowId(item)}
      aria-current={props.current || undefined}
      className="aria-[current]:bg-(--nav-active-surface) aria-[current]:data-[selected=true]:bg-(--nav-active-surface)"
      onSelect={() => props.choose(item)}
    >
      <MakerIcon maker={item.maker} />
      <HintTip content={`${item.model} · ${reads(item)}`}>
        <span className="min-w-0 truncate">{item.label}</span>
      </HintTip>
      {props.provider ? (
        <span className="min-w-0 shrink truncate text-xs text-muted-foreground">
          {item.provider}
        </span>
      ) : null}
      {isNew(item) ? <Badge>New</Badge> : null}
      {item.status === "beta" ? <Badge variant="status">Beta</Badge> : null}
      {props.current && props.refused ? (
        <span className="ms-auto flex shrink-0 items-center gap-1 text-xs text-foreground">
          {/* Only the sign: amber words are too faint on the selected row. */}
          <TriangleAlert
            aria-hidden
            className="size-3.5 text-(--warning-text)"
          />
          Key refused
        </span>
      ) : props.current ? (
        <Check
          aria-hidden
          className="ms-auto size-3.5 shrink-0 text-foreground"
        />
      ) : null}
    </CommandItem>
  );
}

type ListProps = {
  choices: readonly LiveModelChoice[] | undefined;
  failed: boolean;
  maker: string | null;
  query: string;
  current: LiveModelSettings;
  refused: boolean;
  choose: (item: LiveModelChoice) => void;
};

/** Loading, failed, no match or nothing to pick: cmdk shows it only when no row is listed. */
function Note(props: {
  choices: ListProps["choices"];
  failed: boolean;
  addProvider: () => void;
}) {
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
  if (props.choices.length)
    return <CommandEmpty>No model matches.</CommandEmpty>;
  return (
    <CommandEmpty>
      <Button
        type="button"
        size="sm"
        variant="soft"
        onClick={props.addProvider}
      >
        <Plus />
        Add a key
      </Button>
    </CommandEmpty>
  );
}

function Rows(props: ListProps) {
  if (!props.choices) return null;
  const list = filterChoices(props.choices, props.maker, props.query);
  const providers = new Set(props.choices.map((item) => item.provider)).size;
  const row = (item: LiveModelChoice) => (
    <ChoiceRow
      key={rowId(item)}
      item={item}
      provider={providers > 1}
      current={
        item.providerId === props.current.providerId &&
        item.model === props.current.model
      }
      refused={props.refused}
      choose={props.choose}
    />
  );
  const recommended = list.filter(isRecommended);
  const others = list.filter((item) => !isRecommended(item));
  if (!recommended.length) return others.map(row);
  // A heading, not a badge: in the popup a badge leaves no room for the name.
  return (
    <>
      <CommandGroup heading="Recommended" className="p-0">
        {recommended.map(row)}
      </CommandGroup>
      {others.length ? (
        <CommandGroup heading="More models" className="p-0 pt-1">
          {others.map(row)}
        </CommandGroup>
      ) : null}
    </>
  );
}

/**
 * Search over the chosen maker's models (or all), the recommended ones and
 * then the newest first, retired ones left out. We filter ourselves; cmdk only
 * moves the highlight (Up, Down, Enter picks).
 */
export function ModelList(
  props: ListProps & {
    setQuery: (query: string) => void;
    notice: ReactNode;
    addProvider: () => void;
  },
) {
  return (
    <Command
      data-slot="model-list"
      label="Search models"
      shouldFilter={false}
      defaultValue={rowId(props.current)}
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
        <Note
          choices={props.choices}
          failed={props.failed}
          addProvider={props.addProvider}
        />
        <Rows {...props} />
      </CommandList>
    </Command>
  );
}
