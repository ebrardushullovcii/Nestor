import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import {
  ResumeViewModeSchema,
  type JobDetail,
  type ResumeDraft,
  type ResumeViewMode,
} from "@nestor/contracts";
import { useEffectWhileKeptRouteShown } from "../../../shared/layout/kept-route-visibility";
import type { ResumePreviewTarget } from "../../../shared/resume/resume-preview";
import type { ResumeEditorFocusRequest } from "../../editor/resume-editor";

export function useResumeMode() {
  // A null preference follows the draft's default, even when the next draft
  // has another tailoring level. The person's explicit choice stays put.
  const [preferChanges, setPreferChanges] = useState<boolean | null>(null);
  const [letterOpen, setLetterOpen] = useState(false);
  const [letterSaved, setLetterSaved] = useState<{
    jobId: number;
    saved: boolean;
  } | null>(null);
  const onLetterSavedChange = useCallback(
    (jobId: number, saved: boolean) => setLetterSaved({ jobId, saved }),
    [],
  );
  const [focusRequest, setFocusRequest] = useState<{
    reviewKey: string;
    request: ResumeEditorFocusRequest;
  } | null>(null);
  const [activeTarget, setActiveTarget] = useState<{
    reviewKey: string;
    targetId: string;
  } | null>(null);
  const [mode, setMode] = useState<ResumeViewMode>("read");
  const [explicitMode, setExplicitMode] = useState(false);
  const [expandedReview, setExpandedReview] = useState<string | null>(null);
  const consumedMode = useRef<{ key: string; waiting: boolean } | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const { key: navigationKey } = useLocation();
  const parsedMode = ResumeViewModeSchema.safeParse(
    searchParams.get("resumeMode"),
  );
  const requestedMode = parsedMode.success ? parsedMode.data : null;

  const chooseView = (next: ResumeViewMode | "changes") => {
    setExpandedReview(null);
    consumedMode.current = null;
    setLetterOpen(false);
    setMode(next === "changes" ? "read" : next);
    setExplicitMode(false);
    setPreferChanges(next === "changes");
  };
  return {
    display: {
      mode,
      explicitMode,
      expandedReview,
      preferChanges,
      letterOpen,
      letterSaved,
      onLetterSavedChange,
      setExpandedReview,
      setLetterOpen,
      chooseView,
    },
    routing: {
      consumedMode,
      setExplicitMode,
      setMode,
      setPreferChanges,
      setLetterOpen,
      searchParams,
      setSearchParams,
      navigationKey,
      requestedMode,
    },
    focus: { focusRequest, setFocusRequest, activeTarget, setActiveTarget },
  };
}

export function useResumeModeRoute(
  routing: ReturnType<typeof useResumeMode>["routing"],
  job: JobDetail | null,
  draft: ResumeDraft | null,
) {
  const {
    consumedMode,
    setExplicitMode,
    setMode,
    setPreferChanges,
    setLetterOpen,
    searchParams,
    setSearchParams,
    navigationKey,
    requestedMode,
  } = routing;

  useEffect(() => {
    consumedMode.current = null;
    setExplicitMode(false);
  }, [job?.id]);
  useEffectWhileKeptRouteShown(() => {
    if (!requestedMode) {
      if (consumedMode.current?.waiting)
        consumedMode.current = { key: navigationKey, waiting: false };
      else if (
        consumedMode.current &&
        consumedMode.current.key !== navigationKey
      ) {
        consumedMode.current = null;
        setExplicitMode(false);
      }
      return;
    }
    if (!draft || String(job?.id) !== searchParams.get("jobId")) return;
    setMode(requestedMode);
    setPreferChanges(false);
    setLetterOpen(false);
    setExplicitMode(true);
    consumedMode.current = { key: navigationKey, waiting: true };
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete("resumeMode");
        return next;
      },
      { replace: true },
    );
  }, [
    requestedMode,
    navigationKey,
    job?.id,
    draft,
    searchParams,
    setSearchParams,
  ]);
}

export function resumePreviewFocus(
  { focus, display }: ReturnType<typeof useResumeMode>,
  reviewKey: string,
) {
  // On wide panes the editor is already beside the page, but following a
  // preview target still focuses the selected field.
  const { focusRequest, setFocusRequest, activeTarget, setActiveTarget } =
    focus;
  const editFromPreview = (target: ResumePreviewTarget) => {
    if (display.mode !== "edit") display.chooseView("edit");
    setFocusRequest((current) => ({
      reviewKey,
      request: { ...target, key: (current?.request.key ?? 0) + 1 },
    }));
    if (target.targetId)
      setActiveTarget({ reviewKey, targetId: target.targetId });
  };
  return {
    reviewKey,
    editFromPreview,
    editorRequest:
      focusRequest?.reviewKey === reviewKey ? focusRequest.request : null,
    selectedTargetId:
      activeTarget?.reviewKey === reviewKey ? activeTarget.targetId : null,
    setActiveTarget,
  };
}
