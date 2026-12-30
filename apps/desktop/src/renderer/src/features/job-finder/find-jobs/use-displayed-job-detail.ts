import type { JobDetail, JobRow } from "@nestor/contracts";
import { useDetailSwitchMotion } from "@renderer/lib/motion";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useJobDetail } from "../lists";
import { openUrlInJobFinderBrowser } from "../shared/open-outside-links";
import type { JobDetailPaneProps } from "./job-detail-props";

export function useDisplayedJobDetail(input: { props: JobDetailPaneProps }) {
  const { props } = input;
  const { job: loaded, error, retry } = useJobDetail(props.jobId);
  // Moving with J/K keeps the last job drawn until the next one arrives (a
  // few milliseconds), so the pane does not blink to a skeleton on every key.
  // If a background refresh pushed the old job out of the list, drop it once
  // and switch immediately to the incoming row's identity while its details
  // finish loading — never flashing the removed job beside a new highlight.
  const shown = useRef(loaded);
  if (loaded) shown.current = loaded;
  if (props.jobId === null) shown.current = null;
  if (!loaded && shouldDiscardShownJob(shown.current, props)) {
    shown.current = null;
  }
  const fallbackJob =
    !loaded && !shown.current
      ? fallbackJobFromRow(props.fallbackRow, props.jobId)
      : null;
  // Review can change the entire result set. Never show the previous job
  // or its actions while a different match is loading.
  const job =
    props.reviewText === undefined
      ? (loaded ?? shown.current ?? fallbackJob)
      : loaded;
  const switchingJob = Boolean(
    props.jobId !== null && (!loaded || loaded.id !== props.jobId),
  );
  const onDisplayedJobIdChangeRef = useRef(props.onDisplayedJobIdChange);
  onDisplayedJobIdChangeRef.current = props.onDisplayedJobIdChange;
  const displayedJobId = job?.id ?? null;
  useLayoutEffect(() => {
    onDisplayedJobIdChangeRef.current?.(displayedJobId);
  }, [displayedJobId]);
  const onLoadedJobRef = useRef(props.onLoadedJob);
  onLoadedJobRef.current = props.onLoadedJob;
  useEffect(() => {
    if (loaded) onLoadedJobRef.current?.(loaded);
  }, [loaded]);
  // Only the chosen job's own listing opens: while the next job's details
  // load, the last job drawn must not open in its place.
  const jobUrlRef = useRef("");
  jobUrlRef.current = !switchingJob ? (job?.url ?? "") : "";
  const handleOpenListing = useCallback(() => {
    if (jobUrlRef.current) openUrlInJobFinderBrowser(jobUrlRef.current);
  }, []);
  // Another job settles into the pane (J/K, a row click) rather than
  // snapping in; the job already shown never moves.
  const detailRef = useRef<HTMLElement>(null);
  useDetailSwitchMotion(detailRef, job?.id ?? null);
  return {
    loaded,
    error,
    retry,
    fallbackJob,
    job,
    handleOpenListing,
    detailRef,
  };
}

function fallbackJobFromRow(
  row: JobRow | null | undefined,
  jobId: number | null,
): JobDetail | null {
  if (!row || row.id !== jobId) return null;
  return {
    ...row,
    url: "",
    applyUrl: null,
    seenAt: row.foundAt,
    description: "",
    summary: null,
    seniority: null,
    employmentType: null,
    salary: null,
    facts: {
      keySkills: [],
      responsibilities: [],
      minimumQualifications: [],
      preferredQualifications: [],
      benefits: [],
      department: null,
      team: null,
      employerDomain: null,
      atsProvider: null,
    },
    fit: null,
    sightings: [],
  };
}

function shouldDiscardShownJob(
  shown: JobDetail | null,
  props: JobDetailPaneProps,
) {
  return (
    shown &&
    props.jobId !== null &&
    shown.id !== props.jobId &&
    props.isRowInList &&
    !props.isRowInList(shown.id)
  );
}
