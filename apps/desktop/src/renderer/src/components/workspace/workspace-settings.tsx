import { useState, type ReactNode } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { Dialog } from "@renderer/components/ui/dialog";

type Scope = "jobs" | "calls";

/** Names the popup itself, header and all, so it can be found as one box. */
function markSettingsModal(node: HTMLElement | null) {
  node
    ?.closest('[data-slot="dialog"]')
    ?.setAttribute("data-settings-modal", "");
}

/**
 * The one Settings popup, over either workspace. The originating workspace
 * stays mounted and owns navigation and capture.
 */
export function WorkspaceSettings({
  jobs,
  calls,
  close,
  defaultScope = "calls",
  request,
}: {
  jobs: ReactNode;
  calls: ReactNode;
  close: () => void;
  /** Whose settings show first. */
  defaultScope?: Scope;
  /** Changes when something asks for settings again: back to `defaultScope`. */
  request?: string;
}) {
  const [scope, select] = useState<Scope>(defaultScope);
  // Once opened, Job Finder's side stays mounted: it can hold unsaved edits.
  const [visited, visit] = useState(defaultScope === "jobs");
  const [answered, answer] = useState(request);
  if (answered !== request) {
    answer(request);
    select(defaultScope);
  }
  // Clipped, not hidden: a hidden box still scrolls when something in it takes
  // focus, which slid the whole popup a few pixels sideways.
  return (
    <Dialog
      open
      title="Settings"
      closeLabel="Close settings"
      onClose={close}
      headerActions={
        <SegmentedControl
          label="Settings for"
          value={scope}
          onValueChange={(next) => {
            if (next === "jobs") visit(true);
            select(next);
          }}
          options={[
            { label: "Job Finder", value: "jobs" },
            { label: "Live Assistant", value: "calls" },
          ]}
        />
      }
      className="h-[min(43rem,calc(100dvh-3rem))] max-w-[58rem] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-clip p-0 [&>:first-child>div]:items-center [&>:first-child>div]:border-b [&>:first-child>div]:border-(--border) [&>:first-child>div]:py-2.5 [&>:first-child>div]:pr-4 [&>:first-child>div]:pl-5 [&>:first-child_h2]:text-(length:--text-base) [&>:first-child_h2]:pt-0 [&>:first-child_h2]:font-semibold [&>[data-slot=dialog-body]]:-mr-1 [&>[data-slot=dialog-body]]:overflow-clip [&>[data-slot=dialog-body]]:[scrollbar-gutter:auto]!"
    >
      <div className="contents" ref={markSettingsModal}>
        {visited ? (
          <div
            hidden={scope !== "jobs"}
            className="h-full min-h-0 overflow-hidden"
          >
            {jobs}
          </div>
        ) : null}
        {scope === "calls" ? calls : null}
      </div>
    </Dialog>
  );
}
