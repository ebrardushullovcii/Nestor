import type { ReactNode } from "react";

import { cn } from "@renderer/lib/cn";

/**
 * The one measure inside a settings card: a row's text (70ch), its gap and a
 * field-wide control (16rem). Choice cards and inline switch rows end here
 * too, so every card has one right edge for its controls. The Resumes card is
 * the exception: its template gallery, a picture, takes the card's width, so
 * everything in that card does.
 */
export const SETTINGS_MEASURE_CLASS = "max-w-[calc(70ch+1.5rem+16rem)]";

const LAYOUT = {
  /** The control takes the width it needs, and the text the rest. */
  fit: "@min-[28rem]:grid-cols-[minmax(0,1fr)_auto] @min-[28rem]:items-start",
  /** A field, as wide in every row. */
  field: "@min-[28rem]:grid-cols-[minmax(0,1fr)_16rem]",
  /** Under its text: something to drag is judged beside its name, not across the card. */
  below: "",
  /** A switch is small enough to stay beside its text at any width. */
  switch: "grid-cols-[minmax(0,1fr)_auto] items-center",
};

/**
 * One settings row, the same shape as the switch rows: what it is and why on
 * the left at a reading measure (about 70 characters), the control right-aligned
 * to the end of the row, and one hairline between rows. Puts the control under the text when the row itself,
 * not the window, is too narrow for both.
 */
export function SettingsRow(props: {
  label: ReactNode;
  labelId?: string;
  description?: ReactNode;
  /** Below the description: what the current choice means, or a warning. */
  footer?: ReactNode;
  control: ReactNode;
  layout?: keyof typeof LAYOUT;
  className?: string;
  id?: string;
  tabIndex?: number;
}) {
  const { layout = "fit" } = props;
  return (
    <div
      className={cn(
        "@container min-w-0 border-t border-(--surface-panel-border) py-3 first:border-t-0 first:pt-0 last:pb-0",
        props.className,
      )}
      data-settings-row
      id={props.id}
      tabIndex={props.tabIndex}
    >
      <div
        className={cn(
          "grid min-w-0 gap-x-6 gap-y-2",
          LAYOUT[layout],
          // A bare label sits level with its field, not at the field's top edge.
          layout === "field" &&
            !props.description &&
            "@min-[28rem]:items-center",
        )}
      >
        <div className="grid min-w-0 max-w-[70ch] gap-0.5">
          <h4
            className="text-(length:--text-body) font-medium leading-5 text-foreground"
            id={props.labelId}
          >
            {props.label}
          </h4>
          {props.description ? (
            <div className="text-(length:--text-small) leading-5 text-foreground-soft">
              {props.description}
            </div>
          ) : null}
          {props.footer ? (
            <div className="mt-1 grid gap-2 empty:hidden">{props.footer}</div>
          ) : null}
        </div>
        {/* Beside its text, flush to the row's right edge, so those controls share one vertical rail. */}
        <div
          className={cn(
            "flex min-w-0",
            layout !== "below" && "@min-[28rem]:justify-end",
          )}
        >
          {props.control}
        </div>
      </div>
    </div>
  );
}
