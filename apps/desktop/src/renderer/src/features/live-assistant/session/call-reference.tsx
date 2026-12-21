import { type ReactNode, useEffect, useState } from "react";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { cn } from "@renderer/lib/utils";
import type { LiveInterviewBrief } from "@nestor/contracts";
import { AfterPin } from "../popup/pin-button";
import { InterviewBrief } from "../prep/job-brief";
import { CALL_TAB, CALL_TABS } from "../shell/call-styles";

function answerLabel(activity: number) {
  return activity ? "Answers •" : "Answers";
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
      label: "Roles",
      ariaLabel: "Other roles",
    },
  ] as const;
}

/** Keep both inputs mounted when switching between live content and the brief. */
export function CallReference(props: {
  brief: LiveInterviewBrief | null | undefined;
  context: string;
  ready: boolean;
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
  const section = selected ?? "live";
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
      <SegmentedControl
        variant="tabs"
        label="Call view"
        value={section}
        className={cn(
          CALL_TABS,
          popup ? "gap-5 px-3" : "gap-5 px-4",
          popup &&
            "-mx-2.5 -mt-2 w-[calc(100%+1.25rem)] popup-short:-mt-1 popup-short:h-8.5",
        )}
        segmentClassName={CALL_TAB}
        onValueChange={select}
        options={sections(popup, activity)}
      />
      {live}
      <div
        hidden={section === "live"}
        onFocusCapture={() => {
          if (!selected) select("brief");
        }}
        className={cn("min-h-0 flex-1 overflow-y-auto", !popup && "p-4")}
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
