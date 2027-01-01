import type {
  CheckRepliesResult,
  ReplyCheckAmbiguous,
  ReplyCheckState,
} from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { useToast } from "@renderer/components/ui/toast";
import { useEffectWhileKeptRouteShown } from "../shared/layout/kept-route-visibility";

import { useTrackerChangeToast } from "../application-detail/application-detail";
import { describeError } from "../application-detail/use-application";

const IDLE_STATE: ReplyCheckState = {
  status: "idle",
  startedAt: null,
  finishedAt: null,
  checkedApplications: 0,
  updatedApplications: 0,
  addedEvents: 0,
  updatedEvents: 0,
  ambiguousCount: 0,
  undoId: null,
  availability: null,
  summary: null,
  error: null,
};

/**
 * Shared state and action for checking employer replies from the already
 * signed-in embedded mailbox. Keeps Home and Applications in sync over
 * `jobs.onChange` without polling or background timers.
 */
const DISMISSED_NOTICE_STORAGE_KEY = "nestor.reply-check-dismissed-v1";
const dismissedNoticeListeners = new Set<() => void>();

function readDismissedReplyNotice(): string | null {
  try {
    return window.sessionStorage.getItem(DISMISSED_NOTICE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeDismissedReplyNotice(key: string | null): void {
  try {
    if (key === null) {
      window.sessionStorage.removeItem(DISMISSED_NOTICE_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(DISMISSED_NOTICE_STORAGE_KEY, key);
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
  for (const listener of dismissedNoticeListeners) listener();
}

export function useReplyCheck(enabled: boolean) {
  const { showToast } = useToast();
  const showChange = useTrackerChangeToast();
  const [state, setState] = useState<ReplyCheckState>(IDLE_STATE);
  const [checking, setChecking] = useState(false);
  const [ambiguous, setAmbiguous] = useState<ReplyCheckAmbiguous[]>([]);
  const [dismissedAt, setDismissedAtState] = useState<string | null>(() =>
    readDismissedReplyNotice(),
  );
  const setDismissedAt = useCallback((next: string | null) => {
    setDismissedAtState(next);
    writeDismissedReplyNotice(next);
  }, []);
  const mountedRef = useRef(true);
  const seqRef = useRef(0);

  useEffect(() => {
    const sync = () => setDismissedAtState(readDismissedReplyNotice());
    dismissedNoticeListeners.add(sync);
    return () => {
      dismissedNoticeListeners.delete(sync);
    };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadStatus = useCallback(() => {
    if (!enabled || !window.nestor?.tracker?.run) return;
    const seq = ++seqRef.current;
    void window.nestor.tracker
      .run("get_reply_check_status", {})
      .then((next) => {
        if (!mountedRef.current || !next || seq !== seqRef.current) return;
        setState(next);
        if (next.status === "running" || next.ambiguousCount === 0)
          setAmbiguous([]);
        if (next.status !== "running") setChecking(false);
      })
      .catch(() => undefined);
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !window.nestor?.jobs?.onChange) return;
    return window.nestor.jobs.onChange((change) => {
      if (change.cause === "tracker") loadStatus();
    });
  }, [enabled, loadStatus]);

  useEffectWhileKeptRouteShown(() => {
    if (enabled) loadStatus();
  }, [enabled, loadStatus]);

  const checkReplies =
    useCallback(async (): Promise<CheckRepliesResult | null> => {
      if (checking) return null;
      const seq = ++seqRef.current;
      setChecking(true);
      setDismissedAt(null);
      setState((current) => ({
        ...current,
        status: "running",
        error: null,
      }));
      try {
        const result = await window.nestor.tracker.run("check_replies", {});
        if (!mountedRef.current) return result;
        seqRef.current = Math.max(seqRef.current, seq) + 1;
        setState(result);
        setAmbiguous(result.ambiguous);
        setChecking(false);

        if (result.status === "unavailable" || result.status === "failed") {
          showToast({
            title: result.summary ?? "Couldn't check replies",
            tone: "warning",
          });
        } else if (result.undoId !== null && result.updatedApplications > 0) {
          const title = `Checked replies · updated ${result.updatedApplications} ${result.updatedApplications === 1 ? "application" : "applications"}`;
          const ambiguousNote =
            result.ambiguousCount > 0
              ? `${result.ambiguousCount} ${result.ambiguousCount === 1 ? "email" : "emails"} could match multiple roles and ${result.ambiguousCount === 1 ? "was" : "were"} left unchanged.`
              : undefined;
          showChange(title, result, ambiguousNote);
        } else {
          showToast({
            title: result.summary ?? "No new employer replies found.",
            tone: result.ambiguousCount > 0 ? "warning" : "success",
          });
        }
        return result;
      } catch (error) {
        if (mountedRef.current) {
          setChecking(false);
          setState((current) => ({
            ...current,
            status: "failed",
            error: describeError(error),
          }));
        }
        showToast({ title: describeError(error), tone: "warning" });
        return null;
      }
    }, [checking, showChange, showToast]);

  const isRunning = checking || state.status === "running";
  const noticeKey = state.finishedAt ?? state.startedAt ?? state.status;
  // Replies still waiting for a role and changes not yet reviewed outlast
  // later checks that find nothing new.
  const showNotice =
    !isRunning &&
    dismissedAt !== noticeKey &&
    (state.status === "unavailable" ||
      state.status === "failed" ||
      state.ambiguousCount > 0 ||
      Boolean(state.possibleMatches?.length) ||
      Boolean(state.changesToReview?.count) ||
      (state.updatedApplications > 0 && state.undoId !== null));

  const reviewedThrough = state.changesToReview?.through ?? 0;
  const dismissNotice = useCallback(() => {
    setDismissedAt(noticeKey);
    // Dismissing acknowledges the changes it offered; they keep their Undo
    // in Reply tracking. Replies still waiting return with the next check.
    if (reviewedThrough > 0) {
      void window.nestor.tracker
        .replySchedule({ reviewedThrough })
        .catch(() => undefined);
    }
  }, [noticeKey, reviewedThrough]);

  return {
    state,
    isRunning,
    ambiguous,
    showNotice,
    dismissNotice,
    checkReplies,
  };
}
