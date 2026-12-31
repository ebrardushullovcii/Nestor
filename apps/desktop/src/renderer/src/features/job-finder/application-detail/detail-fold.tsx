import { createContext, useContext, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Disclosure } from "@renderer/components/ui/disclosure";

/**
 * The folds the person opened in one application. A run that moves on swaps
 * the sections around them, and an opened fold must stay open through that.
 */
const OpenFolds = createContext<Set<string> | null>(null);

/** Give it the application's id as `key`, so each starts with its folds shut. */
export function DetailFolds(props: { children: ReactNode }) {
  const [opened] = useState(() => new Set<string>());
  return (
    <OpenFolds.Provider value={opened}>{props.children}</OpenFolds.Provider>
  );
}

export function DetailFold(props: {
  icon: LucideIcon;
  summary: string;
  meta?: string | undefined;
  children: ReactNode;
}) {
  const opened = useContext(OpenFolds);
  return (
    <Disclosure
      defaultOpen={opened?.has(props.summary) ?? false}
      onOpenChange={(open) => {
        if (open) opened?.add(props.summary);
        else opened?.delete(props.summary);
      }}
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
