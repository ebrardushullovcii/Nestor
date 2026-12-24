import type { LiveSessionRecord } from "@nestor/contracts";
import { useLayoutEffect, useRef } from "react";
import { hasInterviewer } from "../conversation/asked-by";
import type { CallWorkspace } from "../state/use-call-workspace";
import { FollowUp } from "./follow-up";
import { JobRounds } from "./job-rounds";
import { NextRound } from "./next-round";
import { scrollPane } from "./question-in-view";
import { ReviewNotes } from "./review-notes";

const MARGIN = 16;

/** Stays beside a long page: at its top, or with its end in view when it is taller than the window. */
function useBeside() {
  const side = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = side.current;
    const pane = scrollPane(element);
    if (!element || !pane) return;
    const place = () => {
      const room = pane.clientHeight - element.offsetHeight - MARGIN;
      element.style.top = `${Math.min(MARGIN, room)}px`;
    };
    const sizes = new ResizeObserver(place);
    sizes.observe(element);
    sizes.observe(pane);
    return () => sizes.disconnect();
  }, []);
  return side;
}

/** Beside what there is to read: what to do now. */
export function ReviewSide(props: {
  record: LiveSessionRecord;
  nav: CallWorkspace["nav"];
  ready: boolean;
  reload: () => void;
}) {
  const { record, nav } = props;
  const { session } = record;
  const { job } = session;
  const side = useBeside();
  return (
    <div
      ref={side}
      className="grid content-start gap-5 @min-[54rem]/review:sticky [&>*+*]:border-t [&>*+*]:border-(--border-subtle) [&>*+*]:pt-3"
    >
      {job ? <NextRound job={job} nav={nav} /> : null}
      {hasInterviewer(session) && session.lineCount ? (
        <FollowUp record={record} ready={props.ready} />
      ) : null}
      <ReviewNotes record={record} reload={props.reload} />
      {job ? <JobRounds job={job} current={session.id} nav={nav} /> : null}
    </div>
  );
}
