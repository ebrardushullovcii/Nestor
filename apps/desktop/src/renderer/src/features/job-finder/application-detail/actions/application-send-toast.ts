import {
  type ApplicationDetails,
  type ApplicationWorkState,
} from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useToast, type ToastInput } from "@renderer/components/ui/toast";
import { useEffectWhileKeptRouteShown } from "../../shared/layout/kept-route-visibility";
import { describeError } from "../use-application";
import type { ApplyActionBusy } from "./application-action-types";

const SEND_TOAST_ID = "application-send-result";

let activeSendToastScope: { applicationId: number; jobId: number } | null =
  null;

let viewedJobId: number | null = null;

let viewedApplicationId: number | null = null;

/** State-aware post-Send toast copy so every outcome reports what happened. */
function postSendToast(
  state: ApplicationWorkState | null | undefined,
  receiptCheckPending = false,
): Omit<ToastInput, "id"> {
  if (receiptCheckPending) {
    return { title: "Nestor will check for a receipt without sending again." };
  }
  switch (state) {
    case "submitted":
      return { title: "Application sent.", tone: "success" };
    case "needs_you":
    case "blocked":
      return {
        title: "Action needed to finish sending.",
        tone: "warning",
      };
    case "failed":
      return {
        title: "Apply couldn’t finish. Check the application details.",
        tone: "warning",
      };
    case "uncertain":
      return {
        title: "Send unconfirmed. Check the employer’s site or your email.",
        tone: "warning",
      };
    case "stopped":
      return { title: "Apply stopped. Check the application details." };
    default:
      return {
        title: "The application has not been confirmed sent.",
        tone: "warning",
      };
  }
}

/** Apply's own record of one job's application, kept current as Apply works. */
export function useApplicationWork(jobId: number | null) {
  const { dismissToast } = useToast();
  const [result, setResult] = useState<{
    jobId: number;
    details: ApplicationDetails | null;
  } | null>(null);
  const latest = useRef(jobId);
  latest.current = jobId;
  const dirtyWhileHidden = useRef(false);
  const onShownChange = useRef<(() => void) | null>(null);
  // Reads can overlap and finish out of order. Each is numbered, and one that
  // lands after a newer one is dropped.
  const asked = useRef(0);
  const shown = useRef(0);

  const load = useCallback(async () => {
    const id = latest.current;
    dirtyWhileHidden.current = false;
    if (id === null) return;
    const read = ++asked.current;
    try {
      const [row] = await window.nestor.jobFinder.applicationsForJobs({
        jobIds: [id],
      });
      const details = row
        ? await window.nestor.jobFinder.getApplicationDetails({ id: row.id })
        : null;
      if (latest.current !== id || read < shown.current) return;
      shown.current = read;
      setResult({ jobId: id, details });
    } catch {
      // The tracker can still show its own record if Apply's read fails.
      // Keep any Apply record already drawn for this job during a refresh.
      if (latest.current !== id || read !== asked.current) return;
      shown.current = read;
      setResult((current) =>
        current?.jobId === id ? current : { jobId: id, details: null },
      );
    }
  }, []);

  useEffect(() => {
    setResult(null);
    void load();
  }, [jobId, load]);

  useEffect(
    () =>
      window.nestor.jobFinder.onApplicationsChange((change) => {
        const id = latest.current;
        if (id !== null && (change.ids === null || change.ids.includes(id))) {
          if (onShownChange.current) onShownChange.current();
          else dirtyWhileHidden.current = true;
        }
      }),
    [],
  );

  useEffectWhileKeptRouteShown(() => {
    if (jobId !== null) {
      viewedJobId = jobId;
      if (activeSendToastScope && activeSendToastScope.jobId !== jobId) {
        dismissToast(SEND_TOAST_ID);
        activeSendToastScope = null;
      }
    }
    onShownChange.current = () => void load();
    if (dirtyWhileHidden.current) void load();
    return () => {
      onShownChange.current = null;
    };
  }, [dismissToast, jobId, load]);

  return {
    loaded: result?.jobId === jobId,
    details:
      result?.details?.application.jobId === jobId
        ? (result?.details ?? null)
        : null,
  };
}

export function useViewedApplication({
  props,
}: {
  props: { details: ApplicationDetails | null };
}) {
  const { dismissToast } = useToast();
  const { details } = props;
  const applicationId = details?.application.id ?? null;
  const jobId = details?.application.jobId ?? null;
  useEffect(() => {
    if (applicationId === null || jobId === null) return;
    viewedApplicationId = applicationId;
    viewedJobId = jobId;
    if (
      activeSendToastScope &&
      activeSendToastScope.applicationId !== applicationId
    ) {
      dismissToast(SEND_TOAST_ID);
      activeSendToastScope = null;
    }
  }, [applicationId, dismissToast, jobId]);
}

export function applicationSendCommand({
  application,
  setBusy,
  showToast,
}: {
  application: ApplicationDetails["application"];
  setBusy: (action: ApplyActionBusy) => void;
  showToast: ReturnType<typeof useToast>["showToast"];
}) {
  const send = async () => {
    const targetId = application.id;
    const targetJobId = application.jobId;
    setBusy("send");
    try {
      await window.nestor.jobFinder.sendApplication({ id: targetId });
      const next = await window.nestor.jobFinder.getApplicationDetails({
        id: targetId,
      });
      // Scope the post-Send notice to this application: if the person already
      // moved to another job, never overlay this notice onto that job's view.
      const stillSameSelection =
        (viewedApplicationId === null || viewedApplicationId === targetId) &&
        (viewedJobId === null || viewedJobId === targetJobId);
      if (stillSameSelection) {
        activeSendToastScope = {
          applicationId: targetId,
          jobId: targetJobId,
        };
        showToast({
          id: SEND_TOAST_ID,
          ...postSendToast(
            next?.receipt?.outcome === "outcome_uncertain"
              ? "uncertain"
              : next?.application.state,
            next?.application.receiptCheckPending,
          ),
        });
      }
    } catch (error) {
      const stillSameSelection =
        (viewedApplicationId === null || viewedApplicationId === targetId) &&
        (viewedJobId === null || viewedJobId === targetJobId);
      if (stillSameSelection) {
        activeSendToastScope = {
          applicationId: targetId,
          jobId: targetJobId,
        };
        showToast({
          id: SEND_TOAST_ID,
          title: describeError(error),
          tone: "warning",
        });
      }
    } finally {
      setBusy(null);
    }
  };

  return { send };
}
