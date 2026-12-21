import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@renderer/lib/utils";
import { Toggle as TogglePrimitive } from "radix-ui";

/**
 * shadcn's toggle in Nestor's style. "On" is read from aria-pressed or
 * aria-checked (a toggle-group item), not data-state, so wrapping one in a
 * tooltip trigger, which sets its own data-state, keeps the look.
 * `row` is an option in a list (effort levels); `rail` is a square icon in a
 * side rail with a bar marking the chosen one, as in T3 Code.
 */
const toggleVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-(--radius-button) text-sm font-medium whitespace-nowrap text-foreground-soft transition-colors duration-(--duration-fast) outline-none focus-ring hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50 aria-checked:bg-accent aria-checked:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline:
          "border border-(--control-border) bg-transparent hover:border-(--control-border-hover)",
        row: "w-full justify-start text-left font-normal text-foreground aria-checked:bg-accent/60",
        rail: "relative w-full after:absolute after:-right-1 after:h-5 after:w-0.75 after:rounded-full after:bg-primary after:opacity-0 hover:bg-foreground/10 hover:text-foreground-soft aria-checked:bg-background aria-checked:shadow-xs aria-checked:after:opacity-100",
      },
      size: {
        default: "h-9 min-w-9 px-2",
        sm: "h-8 min-w-8 px-1.5",
        lg: "h-10 min-w-10 px-2.5",
        row: "h-auto min-w-0 px-2 py-1.5",
        square: "aspect-square h-auto min-w-0 px-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Toggle({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof TogglePrimitive.Root> &
  VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Toggle, toggleVariants };
