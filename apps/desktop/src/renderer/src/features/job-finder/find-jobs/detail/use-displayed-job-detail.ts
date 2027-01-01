import type { JobDetail, JobRow } from "@nestor/contracts";
import { useDetailSwitchMotion } from "@renderer/lib/motion";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useJobDetail } from "../../lists";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";
import type { JobDetailPaneProps } from "./job-detail-props";

/** As long as an application's pane is held while it is read. */
const SLOW_READ_MS = 120;

export function useDisplayedJobDetail(input: { props: JobDetailPaneProps }) {
  const { props } = input;
  const { job: loaded, error, retry } = useJobDetail(props.jobId);
  // Moving to another job keeps the last one drawn until the next arrives (a
  // few milliseconds), so the pane never blinks to a skeleton or draws the
  // row's few facts first and then grows. A read that takes longer shows the
  // chosen row's own identity, never a job that has left the list.
  const slow = useSlowRead(props.jobId !== null && !loaded, props.jobId);
  const shown = useRef(loaded);
  if (loaded) shown.current = loaded;
  if (props.jobId === null) shown.current = null;
  if (slow && !loaded && shouldDiscardShownJob(shown.current, props)) {
    shown.current = null;
  }
  const fallbackJob =
    slow && !loaded && !shown.current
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
  const handleOpenListing = useOpenListing(switchingJob ? null : job);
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

/**
 * Only the chosen job's own listing opens: while the next job's details
 * load, the last job drawn must not open in its place.
 */
function useOpenListing(job: JobDetail | null): () => void {
  const url = useRef("");
  url.current = job?.url ?? "";
  return useCallback(() => {
    if (url.current) openUrlInJobFinderBrowser(url.current);
  }, []);
}

/** Whether this job's read has run past the moment a held pane goes unnoticed. */
function useSlowRead(reading: boolean, jobId: number | null): boolean {
  const [slowId, setSlowId] = useState<number | null>(null);
  useEffect(() => {
    if (!reading) return undefined;
    const timer = window.setTimeout(() => setSlowId(jobId), SLOW_READ_MS);
    return () => {
      window.clearTimeout(timer);
      setSlowId(null);
    };
  }, [reading, jobId]);
  return reading && slowId === jobId;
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
