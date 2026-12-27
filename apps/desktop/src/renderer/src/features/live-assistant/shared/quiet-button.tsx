import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";

/** An icon beside words, on their line. All of these, and every "close", have one size and one look. */
export function QuietButton(
  props: Omit<ComponentProps<typeof Button>, "children" | "size"> & {
    icon: LucideIcon;
    "aria-label": string;
    /** Says more than its name, such as the shortcut. */
    hint?: string;
  },
) {
  const { icon: Icon, hint = props["aria-label"], className, ...rest } = props;
  return (
    // Above it: what belongs to it stands below.
    <HintTip content={hint} side="top">
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        // Seen on the tint of a question as well.
        className={cn("hover:bg-foreground/10", className)}
        {...rest}
      >
        <Icon className="size-3.5" />
      </Button>
    </HintTip>
  );
}
