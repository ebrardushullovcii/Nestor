import { Popover } from "radix-ui";
import { WandSparkles } from "lucide-react";
import type { LiveTurn } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { useLiveValue } from "../state/live-store";
import type { Actions } from "./answer-actions";

const revisions = [
  ["shorter", "Shorter"],
  ["simpler", "Simpler"],
  ["technical", "More technical"],
  ["example", "Give an example"],
] as const;

/** Over the conversation, so the answer stays where it is being read. */
export function AdjustAnswer({
  turn,
  actions,
}: {
  turn: LiveTurn;
  actions: Actions;
}) {
  const { parts, run, open, setOpen, busy, mark } = actions;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button variant="ghost" size="xs" pending={busy}>
          <WandSparkles />
          Adjust answer
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="Adjust answer"
          side="top"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            POPOVER_SURFACE_CLASS,
            "static grid max-h-(--radix-popover-content-available-height) max-w-[min(22rem,calc(100vw-1rem))] gap-2 p-2 text-xs text-muted-foreground",
          )}
        >
          <div className="grid grid-cols-2 gap-1">
            {revisions.map(([action, label]) => (
              <Button
                variant="outline"
                size="xs"
                key={action}
                onClick={() => void run(action)}
              >
                {label}
              </Button>
            ))}
          </div>
          {parts.length > 1 ? (
            <Parts
              turnId={turn.id}
              mark={mark}
              parts={parts}
              busy={busy}
              expand={(index) => void run("part", index)}
            />
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Parts({
  turnId,
  mark,
  parts,
  busy,
  expand,
}: {
  turnId: string;
  mark: (index: number, checked: boolean) => void;
  parts: string[];
  busy: boolean;
  expand: (index: number) => void;
}) {
  const checked = useLiveValue((view) => view.checklists?.[turnId]);
  return (
    <section aria-label="Parts of the question">
      <p className="text-xs font-semibold">Parts of the question</p>
      <ul className="mt-1 grid gap-1">
        {parts.map((part, index) => (
          <li key={index} className="flex items-start gap-1">
            <label className="flex flex-1 items-baseline gap-2 leading-5">
              <input
                type="checkbox"
                className="peer accent-primary"
                checked={!!checked?.includes(index)}
                onChange={(event) => mark(index, event.target.checked)}
              />
              <span className="min-w-0 [overflow-wrap:anywhere] text-foreground peer-checked:text-muted-foreground peer-checked:line-through">
                {part}
              </span>
            </label>
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              aria-label={"Expand part " + (index + 1)}
              onClick={() => expand(index)}
            >
              Expand
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
