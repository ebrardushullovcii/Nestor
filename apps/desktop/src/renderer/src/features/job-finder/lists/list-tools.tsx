import {
  ArrowDownWideNarrow,
  Check,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { cn } from "@renderer/lib/cn";
import { PopoverButton } from "../shared/tools/popover-button";
import { CountFigure } from "./status/count-figure";

type DataAttributes = Record<`data-${string}`, string>;

/**
 * The one row of tools above every list: the search box, Filters, the sort.
 * What a filter hides is said by the chips in the count row under it
 * (`ActiveFilter`), so this row never grows. In a narrow list Filters and
 * the sort are their icons, so the search box keeps its room.
 */
export function ListTools(props: { children: ReactNode }) {
  return (
    <div className="@container/tools min-w-0 flex-1" data-list-tools>
      <div className="flex min-w-0 items-center gap-2">{props.children}</div>
    </div>
  );
}

/** The list's own search box. "/" focuses it (`data-list-search`). */
export function ListSearch(props: {
  /** Its accessible name, for example "Find an application". */
  label: string;
  placeholder: string;
  value: string;
  onChange: (text: string) => void;
  title?: string;
  id?: string;
  maxLength?: number;
  data?: DataAttributes;
}) {
  return (
    <div className="relative min-w-24 flex-1">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-2.5 my-auto size-3.5 text-foreground-muted"
      />
      <Input
        {...props.data}
        aria-label={props.label}
        className="w-full pl-8"
        data-list-search
        id={props.id}
        maxLength={props.maxLength}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={props.placeholder}
        size="toolbar"
        title={props.title ?? `${props.placeholder}  /`}
        type="search"
        value={props.value}
      />
    </div>
  );
}

/** The list's order. Every native select draws its own chevron (globals.css). */
export function ListSort<TValue extends string>(props: {
  label: string;
  value: TValue;
  options: readonly { value: TValue; label: string }[];
  onChange: (value: TValue) => void;
  data?: DataAttributes;
}) {
  return (
    <span className="relative inline-flex shrink-0">
      <select
        {...props.data}
        aria-label={props.label}
        className="field-sizing-content h-8 rounded-(--radius-button) border border-transparent bg-foreground/8 pl-3 text-(length:--text-small) font-medium text-foreground outline-none hover:bg-foreground/12 focus-ring @max-[24rem]/tools:w-9 @max-[24rem]/tools:bg-none! @max-[24rem]/tools:px-0 @max-[24rem]/tools:text-transparent @max-[24rem]/tools:[&>option]:text-foreground"
        title={
          props.options.find((option) => option.value === props.value)?.label
        }
        onChange={(event) => props.onChange(event.target.value as TValue)}
        value={props.value}
      >
        {props.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ArrowDownWideNarrow
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 m-auto hidden size-4 @max-[24rem]/tools:block"
      />
    </span>
  );
}

/** Everything that narrows the list, behind one button that says how many are on. */
export function ListFilters(props: {
  /** How many are on. */
  active: number;
  /** What is in it, as the button's tooltip. */
  title?: string;
  width?: number;
  height?: number;
  children: ReactNode | ((close: () => void) => ReactNode);
  data?: DataAttributes;
}) {
  return (
    <PopoverButton
      ariaLabel={props.active > 0 ? `Filters, ${props.active} on` : "Filters"}
      className="[&_svg:not(:first-child)]:hidden @max-[24rem]/tools:px-2"
      data={{ "data-list-filters": "", ...props.data }}
      label="Filters"
      panel={props.children}
      {...(props.title === undefined ? {} : { title: props.title })}
      {...(props.width === undefined ? {} : { width: props.width })}
      {...(props.height === undefined ? {} : { height: props.height })}
    >
      <SlidersHorizontal aria-hidden="true" />
      <span className="@max-[24rem]/tools:hidden">Filters</span>
      {props.active > 0 ? (
        <span className="font-semibold text-(--link) tabular-nums">
          {props.active}
        </span>
      ) : null}
    </PopoverButton>
  );
}

/** One named group inside Filters. */
export function FilterGroup(props: { label: string; children: ReactNode }) {
  return (
    <div aria-label={props.label} className="grid gap-1" role="group">
      <span
        aria-hidden="true"
        className="text-xs font-medium text-foreground-muted"
      >
        {props.label}
      </span>
      {props.children}
    </div>
  );
}

/**
 * One choice inside Filters, with how many it shows. `one` marks a group
 * where a choice replaces the last: a tick instead of a box.
 */
export function FilterOption(props: {
  label: string;
  on: boolean;
  onToggle: () => void;
  one?: boolean;
  count?: number;
  /** False while the count is unread: "–", not 0. */
  countKnown?: boolean;
  /** Names the count for its own checks; the label by default. */
  slot?: string;
  title?: string;
  disabled?: boolean;
  data?: Record<`data-${string}`, string | number | undefined>;
}) {
  return (
    <button
      {...props.data}
      aria-pressed={props.on}
      className="-mx-2 flex h-8 min-w-0 items-center gap-2 rounded-(--radius-small) px-2 text-left text-(length:--text-small) outline-none hover:bg-accent focus-visible:bg-accent focus-ring disabled:cursor-not-allowed disabled:text-(--disabled-foreground)"
      disabled={props.disabled}
      onClick={props.onToggle}
      title={props.title}
      type="button"
    >
      <span
        aria-hidden="true"
        className={cn(
          "grid size-4 shrink-0 place-content-center",
          props.one
            ? "text-(--link)"
            : cn(
                "rounded-(--radius-small) border",
                props.on
                  ? "border-primary-fill bg-primary-fill text-primary-fill-foreground"
                  : "border-(--control-border) bg-(--field)",
              ),
        )}
      >
        {props.on ? <Check className="size-3" strokeWidth={3} /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      {props.count === undefined ? null : (
        <CountFigure
          className="text-foreground-muted"
          count={props.count}
          known={props.countKnown ?? true}
          slot={props.slot ?? `filter:${props.label}`}
        />
      )}
    </button>
  );
}

/** A filter that is on, in the list's count row: what it is, and its off. */
export function ActiveFilter(props: {
  label: string;
  onClear: () => void;
  /** The button's name; "Clear <label>" by default. */
  clearLabel?: string;
  title?: string | undefined;
  data?: DataAttributes;
}) {
  return (
    <span
      {...props.data}
      className="inline-flex h-6 max-w-full min-w-0 items-center rounded-(--radius-small) bg-accent-tint pl-2 text-xs text-foreground"
      data-active-filter
    >
      <span className="min-w-0 truncate" title={props.title ?? props.label}>
        {props.label}
      </span>
      <Button
        aria-label={props.clearLabel ?? `Clear ${props.label}`}
        onClick={props.onClear}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <X aria-hidden="true" />
      </Button>
    </span>
  );
}

/** The list shows one employer only. */
export function EmployerFilter(props: {
  company: string;
  onClear: () => void;
}) {
  return (
    <ActiveFilter
      clearLabel={`Clear employer filter ${props.company}`}
      data={{ "data-company-filter-bar": "" }}
      label={`Employer: ${props.company}`}
      onClear={props.onClear}
    />
  );
}

/** The count row's words and the filters that are on, on one line if they fit. */
export function ListSummary(props: {
  children: ReactNode;
  filters?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="min-w-0">{props.children}</span>
      {props.filters}
    </span>
  );
}
