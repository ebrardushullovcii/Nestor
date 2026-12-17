import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";
import type { LucideIcon } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { shortcutHint } from "../settings/shortcut-labels";
export function SuggestionButton({
  label,
  shortcut,
  icon: Icon,
  onClick,
  primary,
  disabled,
}: {
  label: string;
  shortcut?: string | null | undefined;
  icon: LucideIcon;
  onClick: () => void;
  primary?: boolean;
  disabled?: boolean;
}) {
  return (
    <Tooltip delayDuration={250}>
      <TooltipTrigger asChild>
        <Button
          size="icon-sm"
          variant={primary ? "primary" : "ghost"}
          disabled={!!disabled}
          aria-label={label}
          onClick={onClick}
        >
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        collisionPadding={8}
        className="max-w-[calc(100vw-1rem)]"
      >
        {shortcutHint(label, shortcut)}
      </TooltipContent>
    </Tooltip>
  );
}
