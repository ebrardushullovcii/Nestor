import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { SettingsRow } from "@renderer/components/settings-row";

type DiagnosticExportState =
  | { status: "idle"; message: string }
  | { status: "pending"; message: string }
  | { status: "saved"; message: string }
  | { status: "cancelled"; message: string }
  | { status: "failed"; message: string };

const initialExportState: DiagnosticExportState = {
  status: "idle",
  message: "No diagnostic report has been created in this session.",
};

export function SettingsSupportControls() {
  const [exportState, setExportState] =
    useState<DiagnosticExportState>(initialExportState);
  const isPending = exportState.status === "pending";

  async function exportDiagnostics() {
    if (isPending) {
      return;
    }

    setExportState({
      status: "pending",
      message: "Preparing a local diagnostic report…",
    });

    try {
      const result = await window.nestor.jobFinder.exportDiagnostics();

      setExportState(
        result.status === "saved"
          ? {
              status: "saved",
              message: "Diagnostic report saved on this device.",
            }
          : {
              status: "cancelled",
              message: "Export cancelled. No diagnostic report was saved.",
            },
      );
    } catch {
      setExportState({
        status: "failed",
        message: "Could not export the diagnostic report. Try again.",
      });
    }
  }

  return (
    <SettingsRow
      control={
        <Button
          onClick={() => void exportDiagnostics()}
          pending={isPending}
          size="sm"
          type="button"
          variant="secondary"
        >
          {isPending ? "Preparing report" : "Export diagnostics"}
        </Button>
      }
      description="Save a local report with app status, performance timings, and capability checks. It excludes credentials, resume content, screenshots, transcripts, browser storage, private payloads, URL secrets, and local paths. Nothing is uploaded or transmitted. You choose whether and where to save the report."
      footer={
        <p
          aria-atomic="true"
          aria-live="polite"
          className="text-(length:--text-small) leading-5 text-foreground-soft"
          data-diagnostic-export-status={exportState.status}
          role="status"
        >
          {exportState.message}
        </p>
      }
      label="Export diagnostic report"
    />
  );
}
