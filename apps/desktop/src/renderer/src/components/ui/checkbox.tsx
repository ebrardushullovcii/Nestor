import * as React from "react";
import { CheckIcon, MinusIcon } from "lucide-react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";

import { cn } from "@renderer/lib/utils";

// The 24px button owns the entire target. Its 16px frame keeps the original
// alignment in the row. An oversized pseudo-element made the button itself
// overflow and lost part of the target beside clipped or scrolling content.
const checkboxTargetClassName =
  "peer group/checkbox relative -m-1 inline-grid size-6 shrink-0 place-items-center rounded-(--radius-small) outline-none focus-ring disabled:cursor-not-allowed";

function CheckboxBox({
  checked,
}: {
  checked: React.ComponentProps<typeof CheckboxPrimitive.Root>["checked"];
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="checkbox-box"
      className={cn(
        "pointer-events-none grid size-4 place-content-center rounded-(--radius-small) border border-(--control-border) bg-(--field) transition-[border-color] duration-(--duration-fast) group-hover/checkbox:border-(--control-border-hover)",
        "group-data-[state=checked]/checkbox:border-primary-fill group-data-[state=checked]/checkbox:bg-primary-fill group-data-[state=checked]/checkbox:text-primary-fill-foreground",
        "group-data-[state=indeterminate]/checkbox:border-primary-fill group-data-[state=indeterminate]/checkbox:bg-primary-fill group-data-[state=indeterminate]/checkbox:text-primary-fill-foreground",
        "group-disabled/checkbox:border-(--disabled-border)! group-disabled/checkbox:bg-(--disabled-surface)! group-disabled/checkbox:text-(--disabled-foreground)!",
      )}
    >
      {checked === false ? null : (
        <span
          data-slot="checkbox-indicator"
          className="grid place-content-center text-current transition-none group-data-[state=unchecked]/checkbox:hidden"
        >
          {checked === "indeterminate" ? (
            <MinusIcon className="size-3" strokeWidth={3} />
          ) : (
            <CheckIcon className="size-3" strokeWidth={3} />
          )}
        </span>
      )}
    </span>
  );
}

function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(checkboxTargetClassName, className)}
      {...props}
    >
      <CheckboxBox checked={props.checked} />
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox, CheckboxBox, checkboxTargetClassName };
