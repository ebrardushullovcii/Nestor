import type { ComponentProps, ComponentType, ReactNode } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";

// Unusable it is only fainter: a filled square would read as "on".
const FAINT = "disabled:border-transparent disabled:bg-transparent";
const stripButton = cva("[&_svg]:size-4.5", {
  variants: {
    look: {
      main: FAINT,
      /** The main one, while something else is what to press. */
      second: FAINT,
      /** What it opened is still there. */
      quiet: "aria-expanded:bg-accent aria-expanded:text-foreground",
      end: "text-destructive hover:text-destructive",
    },
  },
  defaultVariants: { look: "quiet" },
});

const VARIANT = {
  main: "primary",
  second: "ghost",
  quiet: "ghost",
  end: "ghost",
} as const;

/** One button on the strip: its icon, with its name and shortcut in a tip. */
export function StripButton({
  icon: Icon,
  label,
  tip,
  shortcut,
  names,
  look,
  ...props
}: {
  icon: ComponentType<{ className?: string }>;
  /** Its name, read aloud. */
  label: string;
  /** Said instead of the name, when that needs more words. */
  tip?: ReactNode;
  shortcut?: string | undefined;
  /** The floating strip has no room for a tip: pointed at, it shows its names on one side. */
  names: "none" | "left" | "right" | undefined;
} & Pick<VariantProps<typeof stripButton>, "look"> &
  Omit<ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <HintTip
      content={tip ?? label}
      shortcut={shortcut}
      side="left"
      delayDuration={100}
      disabled={!!names || !!props["aria-expanded"]}
    >
      <Button
        type="button"
        size="icon"
        variant={VARIANT[look ?? "quiet"]}
        aria-label={label}
        className={stripButton({ look })}
        {...props}
      >
        <Icon />
        {names === "left" || names === "right" ? (
          <span
            aria-hidden
            className={cn(
              "absolute text-(length:--text-small) whitespace-nowrap text-foreground",
              names === "left" ? "right-full mr-5" : "left-full ml-5",
            )}
          >
            {label}
            {shortcut ? (
              <span className="ml-2 text-xs text-muted-foreground">
                {shortcut}
              </span>
            ) : null}
          </span>
        ) : null}
      </Button>
    </HintTip>
  );
}
