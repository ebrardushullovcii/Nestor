import { LayoutGrid, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@renderer/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@renderer/components/ui/tooltip";
import { MakerIcon } from "./maker-icon";

/** The rail's value for "every maker"; a maker name never starts with a space. */
const ALL = " all";

function Tip(props: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{props.children}</TooltipTrigger>
      <TooltipContent side="left">{props.label}</TooltipContent>
    </Tooltip>
  );
}

function RailItem(props: {
  value: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <Tip label={props.label}>
      <ToggleGroupItem
        value={props.value}
        aria-label={props.label}
        // The raised tile alone says which one is chosen.
        className="after:hidden"
      >
        {props.children}
      </ToggleGroupItem>
    </Tip>
  );
}

/** Who makes the models, one logo each; All lists every model and + adds a key. */
export function ModelRail(props: {
  makers: readonly string[];
  maker: string | null;
  pick: (maker: string | null) => void;
  addProvider: () => void;
}) {
  return (
    <div className="flex w-11 flex-col border-r border-border/70 bg-muted/30 [grid-area:rail]">
      <ToggleGroup
        type="single"
        orientation="vertical"
        variant="rail"
        size="square"
        spacing={1}
        role="radiogroup"
        aria-label="Model maker"
        value={props.maker ?? ALL}
        // Pressing the chosen logo again keeps it chosen.
        onValueChange={(value) => {
          if (value) props.pick(value === ALL ? null : value);
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1 [scrollbar-width:none]"
      >
        <RailItem value={ALL} label="All models">
          <LayoutGrid aria-hidden className="size-4" />
        </RailItem>
        <div aria-hidden className="mx-1 shrink-0 border-b border-border/70" />
        {props.makers.map((maker) => (
          <RailItem key={maker} value={maker} label={maker}>
            <MakerIcon maker={maker} className="size-5" />
          </RailItem>
        ))}
      </ToggleGroup>
      <div className="shrink-0 border-t border-border/70 p-1">
        {/* An action, not a filter, so it stays a plain button. */}
        <Tip label="Add a key">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Add a key"
            onClick={props.addProvider}
          >
            <Plus aria-hidden />
          </Button>
        </Tip>
      </div>
    </div>
  );
}
