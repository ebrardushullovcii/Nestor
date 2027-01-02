import { createContext, useContext, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Disclosure } from "@renderer/components/ui/disclosure";

/**
 * The folds the person opened or closed in one application. A run that moves
 * on swaps the sections around them, and each must stay as they left it.
 */
const OpenFolds = createContext<Map<string, boolean> | null>(null);

/** Give it the application's id as `key`, so each starts with its own folds. */
export function DetailFolds(props: { children: ReactNode }) {
  const [opened] = useState(() => new Map<string, boolean>());
  return (
    <OpenFolds.Provider value={opened}>{props.children}</OpenFolds.Provider>
  );
}

export function DetailFold(props: {
  icon: LucideIcon;
  summary: string;
  meta?: string | undefined;
  /** Open until the person closes it: what they have to read right now. */
  startsOpen?: boolean;
  children: ReactNode;
}) {
  const opened = useContext(OpenFolds);
  const startsOpen = props.startsOpen ?? false;
  return (
    <Disclosure
      // A form that becomes ready while it is on screen opens then.
      key={String(startsOpen)}
      defaultOpen={opened?.get(props.summary) ?? startsOpen}
      onOpenChange={(open) => opened?.set(props.summary, open)}
      className="border-t border-(--surface-panel-border) py-1"
      contentClassName="grid min-w-0 gap-3 px-2 pb-3"
      summaryClassName="flex w-full [&>svg:first-child]:order-last"
      summary={
        <>
          <props.icon aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 whitespace-normal text-foreground">
            {props.summary}
          </span>
          {props.meta ? (
            <span
              className="max-w-1/2 truncate text-xs text-foreground-muted tabular-nums"
              title={props.meta}
            >
              {props.meta}
            </span>
          ) : null}
        </>
      }
    >
      {props.children}
    </Disclosure>
  );
}
