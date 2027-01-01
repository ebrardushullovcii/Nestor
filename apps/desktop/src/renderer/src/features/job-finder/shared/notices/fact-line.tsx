import { cn } from "@renderer/lib/cn";
import type { ReactNode } from "react";

export interface Fact {
  key: string;
  node: ReactNode;
}

/**
 * Facts in a row with a dot between each two. Each dot hangs in the gap
 * before its fact, and the line cuts off what hangs past its left edge, so a
 * line that wraps never starts with a stray dot.
 */
export function FactLine(props: {
  facts: readonly Fact[];
  className?: string | undefined;
}) {
  return (
    <p
      className={cn(
        "-ml-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pl-1 text-foreground-soft [clip-path:inset(-4px_-4px_-4px_0)]",
        props.className,
      )}
    >
      {props.facts.map((fact, index) => (
        <span className="relative max-w-full wrap-anywhere" key={fact.key}>
          {index > 0 ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 right-full w-3 text-center select-none"
            >
              {" "}
              ·{" "}
            </span>
          ) : null}
          {fact.node}
        </span>
      ))}
    </p>
  );
}
