import { LayoutGrid, Plus } from "lucide-react";
import type { ReactNode } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";
import { MakerIcon } from "./maker-icon";

/** A square logo button; the bar on its right marks the chosen maker, as in T3 Code. */
function RailButton(props: {
  label: string;
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={props.label}
          aria-pressed={props.pressed}
          onClick={props.onClick}
          className="relative flex aspect-square w-full shrink-0 items-center justify-center rounded-md text-foreground-soft transition-colors after:absolute after:-right-1 after:h-5 after:w-0.75 after:rounded-full after:bg-primary after:opacity-0 hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs aria-pressed:after:opacity-100"
        >
          {props.children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="left">{props.label}</TooltipContent>
    </Tooltip>
  );
}

/** Who makes the models, one logo each; All lists every model and + adds a provider key. */
export function ModelRail(props: {
  makers: readonly string[];
  maker: string | null;
  pick: (maker: string | null) => void;
  addProvider: () => void;
}) {
  return (
    <div className="flex w-11 flex-col border-r border-border/70 bg-muted/30 [grid-area:rail]">
      <div
        role="group"
        aria-label="Model maker"
        className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-1 [scrollbar-width:none]"
      >
        <RailButton
          label="All models"
          pressed={props.maker === null}
          onClick={() => props.pick(null)}
        >
          <LayoutGrid aria-hidden className="size-4" />
        </RailButton>
        <div aria-hidden className="mx-1 shrink-0 border-b border-border/70" />
        {props.makers.map((maker) => (
          <RailButton
            key={maker}
            label={maker}
            pressed={props.maker === maker}
            onClick={() => props.pick(maker)}
          >
            <MakerIcon maker={maker} className="size-5" />
          </RailButton>
        ))}
      </div>
      <div className="shrink-0 border-t border-border/70 p-1">
        <RailButton
          label="Add a provider"
          pressed={false}
          onClick={props.addProvider}
        >
          <Plus aria-hidden className="size-4" />
        </RailButton>
      </div>
    </div>
  );
}
