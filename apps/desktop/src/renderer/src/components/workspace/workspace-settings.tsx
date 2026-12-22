import { useEffect, useState, type ReactNode } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { Dialog } from "@renderer/components/ui/dialog";

type Scope = "jobs" | "calls";
/** The originating workspace stays mounted and owns navigation and capture. */
export function WorkspaceSettings({
  jobs,
  calls,
  close,
  asked,
}: {
  jobs: ReactNode;
  calls: ReactNode;
  close?: () => void;
  /** Changes each time a link asks for a page of the call settings. */
  asked?: number;
}) {
  const [scope, select] = useState<Scope>(close ? "calls" : "jobs");
  const [visited, visit] = useState(!close);
  useEffect(() => {
    if (asked) select("calls");
  }, [asked]);
  const switcher = (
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
  );
  const content = (
    <>
      {visited ? (
        <div
          hidden={scope !== "jobs"}
          className={
            close
              ? "screen-scroll-area h-full min-h-0 overflow-y-auto p-4"
              : "contents"
          }
        >
          {jobs}
        </div>
      ) : null}
      {scope === "calls" ? calls : null}
    </>
  );
  if (!close)
    return (
      <>
        <div className="mb-3 flex flex-wrap items-center gap-3">{switcher}</div>
        {content}
      </>
    );
  return (
    <Dialog
      open
      title="Settings"
      closeLabel="Close settings"
      onClose={close}
      headerActions={switcher}
      className="h-[min(43rem,calc(100dvh-3rem))] max-w-[58rem] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 [&>:first-child>div]:items-center [&>:first-child>div]:border-b [&>:first-child>div]:border-(--border) [&>:first-child>div]:py-2.5 [&>:first-child>div]:pr-4 [&>:first-child>div]:pl-5 [&>:first-child_h2]:text-(length:--text-base) [&>:first-child_h2]:font-semibold [&>[data-slot=dialog-body]]:-mr-1 [&>[data-slot=dialog-body]]:overflow-hidden [&>[data-slot=dialog-body]]:[scrollbar-gutter:auto]"
    >
      {content}
    </Dialog>
  );
}
