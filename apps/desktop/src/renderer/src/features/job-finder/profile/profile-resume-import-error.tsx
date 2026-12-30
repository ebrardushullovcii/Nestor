import { X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import type { ProfileResumePanelProps } from "./profile-resume-panel-types";

export function ProfileResumeImportError({
  visibleImportError,
  onDismissImportError,
  compact = false,
}: {
  visibleImportError: string;
  onDismissImportError: ProfileResumePanelProps["onDismissImportError"];
  compact?: boolean;
}) {
  return (
    <div
      className={
        compact
          ? "flex w-full flex-wrap items-start justify-between gap-x-4 gap-y-2 rounded-(--radius-field) border border-(--surface-panel-border) border-l-2 border-l-(--warning-border) bg-(--surface-panel) px-3 py-2 text-sm leading-6 text-foreground"
          : "flex flex-wrap items-start justify-between gap-x-4 gap-y-2 rounded-(--radius-field) border border-(--surface-panel-border) border-l-2 border-l-(--warning-border) bg-(--surface-well) px-4 py-3 text-sm leading-6 text-foreground"
      }
      data-profile-resume-import-error
      role="alert"
    >
      <div className="flex min-w-0 flex-1 basis-80 items-start gap-2">
        <span
          aria-hidden="true"
          className="mt-2 size-1.5 shrink-0 rounded-full bg-(--warning-text)"
        />
        <p className="min-w-0 flex-1">{visibleImportError}</p>
      </div>
      {onDismissImportError ? (
        <Button
          aria-label="Dismiss import error"
          onClick={onDismissImportError}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <X className="size-4" />
        </Button>
      ) : null}
    </div>
  );
}
