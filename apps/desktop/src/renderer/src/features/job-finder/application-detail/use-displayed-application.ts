import {
  type ApplicationDetails,
  type TrackedApplication,
} from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";
import { useDetailSwitchMotion } from "@renderer/lib/motion";
import { useApplicationWork } from "./handoff/application-work";
import { useApplication } from "./use-application";
import type { ApplicationDetailProps } from "./application-detail-props";

export function useDisplayedApplication({
  props,
}: {
  props: ApplicationDetailProps;
}) {
  const { application, error: readError, reload } = useApplication(props.jobId);
  const liveWork = useApplicationWork(props.jobId);
  // Hold the last complete pane while both reads settle. The Apply record
  // decides whether the header or the submission section owns the resume
  // and listing controls, so the new detail needs both before it first paints.
  const shownRef = useRef<{
    application: TrackedApplication;
    work: ApplicationDetails | null;
  } | null>(null);
  const current =
    application?.job.id === props.jobId && liveWork.loaded ? application : null;
  if (current)
    shownRef.current = { application: current, work: liveWork.details };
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
  const snapshot = holdOver ? null : shownRef.current;
  const shown = snapshot?.application ?? null;
  const stale = shown !== null && shown !== current;
  return {
    shown,
    readError,
    reload,
    holdOver,
    work: snapshot?.work ?? null,
    stale,
  };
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
