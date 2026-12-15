import { type ReactNode, useEffect, useState } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import type { LiveInterviewBrief } from "@nestor/contracts";
import { AfterPin } from "../popup/pin-button";
import { InterviewBrief } from "./job-brief";

function answerLabel(activity: number) {
  return activity ? "Chat •" : "Chat";
}

function sections(popup: boolean | undefined, activity: number) {
  return [
    {
      value: "live",
      label: popup ? answerLabel(activity) : "Transcript",
    },
    { value: "brief", label: "Brief" },
    { value: "company", label: "Company" },
    {
      value: "roles",
      label: popup ? "Roles" : "Other roles",
      ariaLabel: "Other roles",
    },
  ] as const;
}

function defaultSection(lines: number | undefined, popup: boolean | undefined) {
  return popup || lines ? "live" : "brief";
}

/** Keep both inputs mounted when switching between live content and the brief. */
export function CallReference(props: {
  brief: LiveInterviewBrief | null | undefined;
  context: string;
  ready: boolean;
  lineCount?: number;
  activity?: number;
  screenshotId?: string | undefined;
  popup?: boolean;
  children: ReactNode;
}) {
  const {
    brief,
    context,
    ready,
    popup,
    children,
    activity = 0,
    screenshotId,
  } = props;
  const [selected, select] = useState<"brief" | "live" | "company" | "roles">();
  useEffect(() => {
    if (screenshotId) select("live");
  }, [screenshotId]);
  const section = selected ?? defaultSection(props.lineCount, popup);
  // Preserve the chat and its draft even when the brief arrives after startup.
  const live = (
    <div
      key="live"
      className={!brief || section === "live" ? "contents" : "hidden"}
    >
      {children}
    </div>
  );
  if (!brief) return <>{live}</>;
  const panel = section === "company" || section === "roles" ? section : "role";
  return (
    <>
      <div
        className={
          popup ? "" : "border-b border-(--surface-panel-border) px-4 py-2"
        }
      >
        <SegmentedControl
          label="Call view"
          value={section}
          className="w-fit overflow-x-auto"
          segmentClassName={popup ? "px-1.5 text-xs" : "px-2"}
          onValueChange={select}
          options={sections(popup, activity)}
        />
      </div>
      {live}
      <div
        hidden={section === "live"}
        onFocusCapture={() => {
          if (!selected) select("brief");
        }}
        className={
          popup
            ? "min-h-0 flex-1 overflow-y-auto"
            : "min-h-0 flex-1 overflow-y-auto p-4"
        }
      >
        <AfterPin.Provider value={popup ? () => select("live") : undefined}>
          <InterviewBrief
            context={context}
            panel={panel}
            brief={brief}
            ready={ready}
          />
        </AfterPin.Provider>
      </div>
    </>
  );
}
