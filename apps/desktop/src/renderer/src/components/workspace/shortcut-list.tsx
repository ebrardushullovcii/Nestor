import { useId, type ReactNode } from "react";

import { cn } from "@renderer/lib/cn";

interface ShortcutGroup {
  group: string;
  entries: readonly {
    rowId: string;
    label: string;
    scope?: ReactNode;
    combos: readonly (readonly string[])[];
  }[];
}

export function ShortcutList({
  className,
  groups,
  omitPlus = false,
}: {
  /** Extra classes for the scroll region (a host's own bottom room or fade). */
  className?: string;
  groups: readonly ShortcutGroup[];
  omitPlus?: boolean;
}) {
  const titleId = useId();
  return (
    <div
      className={cn(
        "grid min-h-0 content-start gap-4 overflow-y-auto overscroll-contain pr-1 pb-1",
        className,
      )}
      data-workspace-shortcuts-list
    >
      {groups.map(({ group, entries }, index) => (
        <section
          aria-labelledby={`${titleId}-${index}`}
          className="grid gap-1"
          data-workspace-shortcut-group={group}
          key={group}
        >
          <h3
            className="border-b border-(--surface-panel-border) pb-1.5 text-(length:--text-small) font-semibold text-(--text-headline)"
            id={`${titleId}-${index}`}
          >
            {group}
          </h3>
          <ul className="m-0 grid list-none p-0">
            {entries.map((entry) => (
              <li
                className="grid min-h-9 grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-b border-(--surface-panel-border)/60 py-1 last:border-b-0"
                data-workspace-shortcut-row
                key={entry.rowId}
              >
                <span className="grid min-w-0 gap-0.5">
                  <span className="text-(length:--text-item) text-foreground">
                    {entry.label}
                  </span>
                  {entry.scope ? (
                    <span className="text-(length:--text-tiny) leading-4 text-foreground-muted">
                      {entry.scope}
                    </span>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {entry.combos.length === 0 ? (
                    <span className="text-xs text-foreground-muted">Off</span>
                  ) : null}
                  {entry.combos.map((keycaps, comboIndex) => (
                    <span
                      className="flex items-center gap-1"
                      key={keycaps.join("+")}
                    >
                      {comboIndex > 0 ? (
                        <span className="text-(length:--text-tiny) text-foreground-muted">
                          or
                        </span>
                      ) : null}
                      {keycaps.map((keycap, keycapIndex) => (
                        <span
                          className="flex items-center gap-1"
                          key={`${keycapIndex}:${keycap}`}
                        >
                          {keycapIndex > 0 && !omitPlus ? (
                            <span
                              aria-hidden="true"
                              className="text-(length:--text-tiny) text-foreground-muted"
                            >
                              +
                            </span>
                          ) : null}
                          <kbd className="inline-flex min-w-7 items-center justify-center rounded-(--radius-small) border border-(--surface-panel-border) bg-(--input) px-1.5 py-0.5 text-(length:--text-tiny) font-medium text-foreground">
                            {keycap}
                          </kbd>
                        </span>
                      ))}
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
