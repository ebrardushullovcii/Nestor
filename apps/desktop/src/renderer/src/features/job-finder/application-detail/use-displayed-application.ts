import { type TrackedApplication } from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";
import { useDetailSwitchMotion } from "@renderer/lib/motion";
import { useApplicationWork } from "./application-work";
import { useApplication } from "./use-application";
import type { ApplicationDetailProps } from "./application-detail-props";

export function useDisplayedApplication({
  props,
}: {
  props: ApplicationDetailProps;
}) {
  const { application, error: readError, reload } = useApplication(props.jobId);
  const liveWork = useApplicationWork(props.jobId);
  // Moving to another application keeps the last one drawn (inert, and
  // marked busy) while the next one is read, usually within a frame, so the
  // pane never blinks to a placeholder between two applications. A read
  // still going after the placeholder's own wait (120 ms) shows the new
  // one's title over the placeholder instead, so a slow read never leaves
  // the previous application up as if it were the one picked. A read that
  // fails, or no application picked, never shows the previous one.
  const shownRef = useRef<TrackedApplication | null>(null);
  const current =
    application && application.job.id === props.jobId ? application : null;
  if (current) shownRef.current = current;
  if (props.jobId === null || (readError && !current)) shownRef.current = null;
  const reading = current === null && props.jobId !== null && !readError;
  const [heldTooLong, setHeldTooLong] = useState<number | null>(null);
  useEffect(() => {
    if (!reading) return undefined;
    const id = window.setTimeout(() => setHeldTooLong(props.jobId), 120);
    return () => {
      window.clearTimeout(id);
      setHeldTooLong(null);
    };
  }, [reading, props.jobId]);
  const holdOver = reading && heldTooLong === props.jobId;
  const shown = current ?? (holdOver ? null : shownRef.current);
  const stale = shown !== null && shown !== current;
  // Its record, read for the same job only: one read for the next job can
  // land before that job's application does.
  const work =
    liveWork && liveWork.application.jobId === shown?.job.id ? liveWork : null;

  return { shown, readError, reload, holdOver, work, stale };
}

export function useApplicationDetailMotion({
  shown,
}: {
  shown: TrackedApplication | null;
}) {
  // Another application settles into the pane rather than snapping in.
  const detailRef = useRef<HTMLElement>(null);
  useDetailSwitchMotion(detailRef, shown?.job.id ?? null);

  return { detailRef };
}
