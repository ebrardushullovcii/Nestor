import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";

/** Every tile is the same box; only the button to press for an answer is tinted. */
const stripButton = cva("w-full min-w-0 px-0 text-xs", {
  variants: {
    look: {
      main: "border-primary/30 bg-(--nav-active-surface) text-(--nav-active-foreground) hover:border-primary hover:bg-(--nav-active-surface) hover:text-(--nav-active-foreground)",
      quiet: "",
      end: "text-destructive hover:text-destructive",
    },
    named: {
      always: "h-12",
      roomy: "h-8 [@media(min-width:400px)_and_(min-height:420px)]:h-12",
    },
  },
  defaultVariants: { look: "quiet", named: "roomy" },
});

/** One tile on the strip: its icon over one short word, or the icon alone in a small popup. */
export function StripButton({
  icon: Icon,
  label,
  name,
  hint,
  floating,
  look,
  ...props
}: {
  icon: LucideIcon;
  /** The full action, read aloud. */
  label: string;
  /** The one word under the icon. */
  name: string;
  hint: string;
  /** The floating strip is all buttons, so no tooltip fits beside them. */
  floating: boolean;
} & Pick<VariantProps<typeof stripButton>, "look"> &
  Omit<ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <HintTip content={hint} side="left" disabled={floating}>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={label}
        className={stripButton({ look, named: floating ? "always" : "roomy" })}
        {...props}
      >
        {/* One element, because the button lays its own children out in a row. */}
        <span className="grid justify-items-center gap-1">
          <Icon className="size-4" />
          <span
            data-strip-label
            className={cn(
              "leading-4",
              !floating &&
                "hidden [@media(min-width:400px)_and_(min-height:420px)]:block",
            )}
          >
            {name}
          </span>
        </span>
      </Button>
    </HintTip>
  );
}
