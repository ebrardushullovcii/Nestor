import type { DesktopBrowserState, NeedsYouPageGroup } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useEffect, useState } from "react";
import { plural } from "../../shared/triage-format";
import { PageStep } from "./page-step";

/** One subscription for the whole Workbench. Page titles, redirects and
 * progress updates leave the cards alone unless a handoff changes. */
export function useOpenPageTasks(enabled: boolean) {
  const [ids, setIds] = useState<ReadonlySet<number> | null>(null);
  useEffect(() => {
    const browser = window.nestor.browser;
    if (!enabled || !browser?.onStateChanged) {
      setIds(null);
      return;
    }
    let revision = -1;
    let live = true;
    const accept = (state: DesktopBrowserState) => {
      if (!live || state.revision < revision) return;
      revision = state.revision;
      const next = new Set<number>();
      for (const tab of state.tabs) {
        if (tab.handoffTaskId) next.add(tab.handoffTaskId);
      }
      setIds((old) =>
        old && old.size === next.size && [...next].every((id) => old.has(id))
          ? old
          : next,
      );
    };
    const stop = browser.onStateChanged(accept);
    void browser.getState().then(accept, () => undefined);
    return () => {
      live = false;
      stop();
    };
  }, [enabled]);
  return ids;
}

/** One employer's (or job site's) page steps, under how much they hold up. */
export function PageGroup(props: {
  openPages: ReadonlySet<number> | null;
  group: NeedsYouPageGroup;
  busy: boolean;
  isOn: (ids: readonly number[]) => boolean;
  onSelect: (ids: readonly number[], on: boolean) => void;
  onPark: (ids: readonly number[]) => void;
  onSkip: (ids: readonly number[]) => void;
  onResolved: (id: number) => void;
}) {
  const { group } = props;
  const antiBot = group.items
    .filter((item) => item.antiBot)
    .map((item) => item.task.id);
  return (
    <section
      aria-label={group.label}
      className="grid gap-4 surface-panel-shell rounded-(--radius-panel) border border-(--surface-panel-border) p-5"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-medium">
          {group.waiting
            ? `${plural(group.waiting, "application", "applications")} waiting at ${group.label}`
            : group.label}
        </h3>
        {antiBot.length > 1 ? (
          <Button
            disabled={props.busy}
            onClick={() => props.onPark(antiBot)}
            size="sm"
            variant="ghost"
          >
            Park {antiBot.length} site checks
          </Button>
        ) : null}
      </header>
      <div className="grid gap-4">
        {group.items.map((item) => (
          <PageStep
            openInNestor={props.openPages?.has(item.task.id) ?? null}
            busy={props.busy}
            item={item}
            key={`${item.task.id}:${item.accessCheck ?? "open"}:${item.failedChecks?.length ?? 0}`}
            onPark={() => props.onPark([item.task.id])}
            onResolved={() => props.onResolved(item.task.id)}
            onSelect={(on) => props.onSelect([item.task.id], on)}
            onSkip={() => props.onSkip([item.task.id])}
            selected={props.isOn([item.task.id])}
          />
        ))}
      </div>
    </section>
  );
}
