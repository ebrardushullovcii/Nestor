import type {
  RescoreSavedJobsPreview,
  RescoreSavedScope,
  SelectedFitPreview,
} from "@nestor/contracts";
import { useToast } from "@renderer/components/ui/toast";
import { useCallback, useImperativeHandle, useRef, useState } from "react";
import { useJobFinderOverlayOwnership } from "../../shared/navigation/job-finder-overlay-ownership";
import type {
  RescoreOpenRequest,
  RescoreSavedJobsProps,
  Selection,
} from "./rescore-preview-props";

export function describeError(error: unknown, fallback: string): string {
  return error instanceof Error
    ? error.message.replace(
        /^Error invoking remote method '[^']+': (Error: )?/u,
        "",
      ) || fallback
    : fallback;
}

type PreviewState =
  | { kind: "loading"; scope: RescoreSavedScope }
  | {
      kind: "ready";
      preview: RescoreSavedJobsPreview & { ids?: SelectedFitPreview["ids"] };
    }
  | { kind: "error"; scope: RescoreSavedScope; message: string };
export function useRescorePreview(input: { props: RescoreSavedJobsProps }) {
  const { props } = input;
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<RescoreSavedScope>("found");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [state, setState] = useState<PreviewState>({
    kind: "loading",
    scope: "found",
  });
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Every preview request takes a number; only the latest one may answer,
  // so a slow answer for the scope the person left never replaces the one
  // they are looking at.
  const requestRef = useRef(0);
  // Every opening of the dialog takes a number; `openInstanceRef` holds the
  // one on screen (null while closed). A re-score that settles after its
  // dialog was closed, or closed and opened again, must not close or write
  // into the dialog the person is looking at now.
  const dialogInstanceRef = useRef(0);
  const openInstanceRef = useRef<number | null>(null);
  // The lock belongs to the live request, not to the dialog: closing never
  // releases it, only that request settling does. The ref also stops a
  // second click landing before React re-renders the disabled button.
  const submittingRef = useRef(false);

  const loadPreview = useCallback(
    (next: RescoreSavedScope, selected: Selection | null) => {
      const request = ++requestRef.current;
      setState({ kind: "loading", scope: next });
      const read = selected
        ? window.nestor.jobs.run("rescore_selected_preview", selected)
        : window.nestor.jobs.run("rescore_saved_preview", { scope: next });
      read
        .then((preview) => {
          if (request !== requestRef.current) return;
          setState({ kind: "ready", preview });
        })
        .catch((error: unknown) => {
          if (request !== requestRef.current) return;
          setState({
            kind: "error",
            scope: next,
            message: describeError(error, "Couldn’t count your saved jobs."),
          });
        });
    },
    [],
  );

  const close = useCallback(() => {
    // An answer that arrives after closing is for a preview no one sees.
    requestRef.current += 1;
    openInstanceRef.current = null;
    setOpen(false);
    setSubmitError(null);
  }, []);

  // The shell's own shortcuts ("/", "?", Cmd/Ctrl+B) stand down while this
  // dialog owns the window.
  useJobFinderOverlayOwnership({ active: open, close, modal: true });

  const openPreview = useCallback(
    (request: RescoreOpenRequest | null) => {
      openInstanceRef.current = ++dialogInstanceRef.current;
      const initialScope: RescoreSavedScope =
        request && "scope" in request ? request.scope : "found";
      const selected: Selection | null =
        request && !("scope" in request) ? request : null;
      setScope(initialScope);
      setSelection(selected);
      setSubmitError(null);
      setOpen(true);
      loadPreview(initialScope, selected);
    },
    [loadPreview],
  );
  useImperativeHandle(props.ref, () => openPreview, [openPreview]);

  const chooseScope = (next: RescoreSavedScope) => {
    setScope(next);
    setSubmitError(null);
    loadPreview(next, null);
  };

  const preview =
    state.kind === "ready" && state.preview.scope === scope
      ? state.preview
      : null;
  const rowCount = preview?.rowCount ?? 0;
  const frozenIds = preview?.ids ?? [];
  const canConfirm =
    preview !== null &&
    rowCount > 0 &&
    !submitting &&
    (!selection || frozenIds.length === rowCount);

  return {
    showToast,
    open,
    scope,
    selection,
    state,
    submitting,
    setSubmitting,
    submitError,
    setSubmitError,
    openInstanceRef,
    submittingRef,
    loadPreview,
    close,
    openPreview,
    chooseScope,
    preview,
    rowCount,
    frozenIds,
    canConfirm,
  };
}
