import type { ReactNode } from "react";

import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";

export type PageTab<TValue extends string> = Omit<
  SegmentedControlOption<TValue>,
  "label"
> & {
  label: string;
  /** The tab's count, already drawn (`CountFigure`), and anything after it. */
  count?: ReactNode;
  /** Extra attributes for the label, for example a `data-*` hook. */
  data?: Record<`data-${string}`, string | number | undefined>;
};

/**
 * The tabs of a screen, beside its title (`PageHeader`'s `tabs`): one look
 * and one height on every screen. `null` when what is shown is none of them.
 */
export function PageTabs<TValue extends string>(props: {
  label: string;
  tabs: readonly PageTab<TValue>[];
  value: TValue | null;
  onSelectedClick?: (value: TValue) => void;
  onChange: (value: TValue) => void;
}) {
  return (
    <SegmentedControl<string>
      // As tall as the header's 32px buttons.
      className="h-8 shrink-0"
      label={props.label}
      onSelectedClick={(value) => props.onSelectedClick?.(value as TValue)}
      onValueChange={(value) => props.onChange(value as TValue)}
      options={props.tabs.map(({ count, data, label, ...tab }) => ({
        ...tab,
        label: (
          <span className="flex items-center gap-1.5" {...data}>
            {label}
            {count}
          </span>
        ),
      }))}
      value={props.value ?? ""}
      variant="tabs"
    />
  );
}
