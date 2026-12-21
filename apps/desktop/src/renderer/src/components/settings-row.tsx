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

/**
 * One settings row, the same shape as the switch rows: what it is and why on
 * the left at a reading measure (about 70 characters), the control right-aligned
 * to the end of the shared settings measure (`SETTINGS_MEASURE_CLASS`), and one
 * hairline between rows. Wraps the control under the text when the pane is too
 * narrow for both.
 */
export function SettingsRow(props: {
  label: ReactNode;
  labelId?: string;
  description?: ReactNode;
  /** Below the description: what the current choice means, or a warning. */
  footer?: ReactNode;
  control: ReactNode;
  className?: string;
  id?: string;
  tabIndex?: number;
}) {
  return (
    <div
      className={cn(
        "grid min-w-0 gap-x-6 gap-y-2 border-t border-(--surface-panel-border) py-3 first:border-t-0 first:pt-0 last:pb-0 md:grid-cols-[minmax(0,70ch)_minmax(0,1fr)] md:items-start md:justify-start",
        props.className,
      )}
      data-settings-row
      id={props.id}
      tabIndex={props.tabIndex}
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
          <div className="mt-1 grid gap-2">{props.footer}</div>
        ) : null}
      </div>
      {/* Right-aligned flush to the shared settings measure edge (70ch + 1.5rem + 16rem)
          so controls across App & device, Resumes, and Applying share one vertical rail. */}
      <div className="flex min-w-0 md:justify-end">{props.control}</div>
    </div>
  );
}
