import { useCallback, useRef, useState } from "react";
import type { ResumeImportProgressEvent } from "@nestor/contracts";
import type { WorkflowReader } from "../workspace/use-profile-workflow-reader";
import type { RunProfileWorkflow } from "../workspace/use-profile-workflow-runner";

export function useProfileResumeImportState() {
  const [importError, setImportError] = useState<string | null>(null);
  const [importProgress, setImportProgress] =
    useState<ResumeImportProgressEvent | null>(null);

  // An import waiting on its file picker, with no progress yet.
  const importWaiting = useRef(false);
  // Defer onChange workflow reads during foreground import/refresh so an
  // in-flight import is not interrupted by refreshProfileSetup in main.
  const importInFlight = useRef(false);
  const deferredRefresh = useRef(false);
  const clearImportError = useCallback(() => setImportError(null), []);

  return {
    importError,
    setImportError,
    importProgress,
    setImportProgress,
    importWaiting,
    importInFlight,
    deferredRefresh,
    clearImportError,
  };
}

type ResumeImportState = ReturnType<typeof useProfileResumeImportState>;

export function buildResumeImportActions(
  resume: ResumeImportState,
  reader: WorkflowReader,
  run: RunProfileWorkflow,
) {
  const {
    importError,
    setImportError,
    importProgress,
    setImportProgress,
    importWaiting,
    importInFlight,
    deferredRefresh,
    clearImportError,
  } = resume;
  const { live, refresh, readAgain } = reader;
  return {
    importError,
    importProgress,
    clearImportError,
    importResume: (importOptions?: {
      retryInterrupted?: boolean;
      droppedFile?: File;
    }) =>
      run(
        "import",
        async () => {
          setImportProgress(null);
          setImportError(null);
          importWaiting.current = importOptions?.retryInterrupted !== true;
          importInFlight.current = true;
          deferredRefresh.current = false;
          readAgain.current = false;
          try {
            return await window.nestor.profileWorkflow.importResume(
              (progress) => {
                importWaiting.current = false;
                if (live.current) setImportProgress(progress);
              },
              importOptions,
            );
          } catch (reason) {
            if (deferredRefresh.current && live.current) {
              deferredRefresh.current = false;
              void refresh();
            }
            throw reason;
          } finally {
            importWaiting.current = false;
            importInFlight.current = false;
            deferredRefresh.current = false;
            if (live.current) setImportProgress(null);
          }
        },
        {
          action: "import your resume",
          onSuccess: () => setImportError(null),
          onError: (userMessage) => setImportError(userMessage),
        },
      ),
    cancelImportResume: (stopProcessing?: boolean) =>
      window.nestor.profileWorkflow.cancelImportResume(stopProcessing),
    analyzeResume: () =>
      run(
        "analyze",
        async () => {
          setImportError(null);
          importInFlight.current = true;
          deferredRefresh.current = false;
          readAgain.current = false;
          try {
            return await window.nestor.profileWorkflow.run({
              type: "analyze_resume",
            });
          } catch (reason) {
            if (deferredRefresh.current && live.current) {
              deferredRefresh.current = false;
              void refresh();
            }
            throw reason;
          } finally {
            importInFlight.current = false;
            deferredRefresh.current = false;
          }
        },
        {
          action: "read your resume again",
          onSuccess: () => setImportError(null),
          onError: (userMessage) => setImportError(userMessage),
        },
      ),
  };
}
