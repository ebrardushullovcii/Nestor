import type { ComponentProps } from "react";
import { SettingsRow as SharedSettingsRow } from "@renderer/components/settings-row";
import { cn } from "@renderer/lib/cn";

/**
 * The shared settings row, sized for the popup: the control takes the width
 * it needs and ends at the pane's right edge, and the text takes the rest.
 */
export function SettingsRow({
  className,
  ...props
}: ComponentProps<typeof SharedSettingsRow>) {
  return (
    <SharedSettingsRow
      {...props}
      className={cn("md:grid-cols-[minmax(0,1fr)_auto]", className)}
    />
  );
}
