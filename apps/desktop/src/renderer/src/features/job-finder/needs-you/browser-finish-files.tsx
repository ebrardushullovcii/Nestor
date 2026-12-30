import type { ApplicationDetails } from "@nestor/contracts";
import type { FinishFile } from "./browser-finish-details";
import { FileRow, filesLeadCopy, Step } from "./browser-finish-details";

export function BrowserFinishFiles({
  n,
  files,
  props,
  showAttachmentStatus,
}: {
  n: number;
  files: FinishFile[];
  props: {
    blockedUrl?: string;
    resourcesOnly?: boolean;
    record: ApplicationDetails | null | undefined;
    disabled: boolean;
    onOpen: (browser: "own" | "nestor") => void;
    onSettle: ((sent: boolean) => void) | null;
  };
  showAttachmentStatus: boolean;
}) {
  return (
    <Step
      n={n}
      title={
        files.length === 1 && files[0]?.status === "prepared"
          ? "Attach this file"
          : "Files for this form"
      }
    >
      <p className="text-sm text-foreground-soft">{filesLeadCopy(files)}</p>
      <ul
        aria-label="Files to attach"
        className="divide-y divide-(--surface-panel-border) rounded-(--radius-field) border border-(--surface-panel-border)"
      >
        {files.map((file, index) => (
          <FileRow
            disabled={props.disabled}
            file={file}
            key={`${index}:${file.fileName}`}
            showAttachmentStatus={showAttachmentStatus}
          />
        ))}
      </ul>
    </Step>
  );
}
