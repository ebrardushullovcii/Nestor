import {
  ArrowLeftToLine,
  Download,
  ExternalLink,
  FileText,
  LoaderCircle,
} from "lucide-react";
import { ActionMenu, type MenuAction } from "../../shared/tools/action-menu";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";

interface ResumeJobMenuProps {
  url: string;
  onMoveBack: () => void;
  /** A draft can be exported while its editing toolbar is in view. */
  exportOptions?: {
    busy: boolean;
    format: "pdf" | "docx" | null;
    download: (format: "pdf" | "docx") => Promise<void>;
  };
}

export function ResumeJobMenu({
  url,
  onMoveBack,
  exportOptions,
}: ResumeJobMenuProps) {
  const actions: MenuAction[] = [
    {
      label: "Open the listing",
      title: "Open the listing",
      icon: ExternalLink,
      onSelect: () => openUrlInJobFinderBrowser(url),
      restoreFocus: true,
    },
    {
      label: "Move back to Find jobs",
      title: "Move back to Find jobs",
      icon: ArrowLeftToLine,
      onSelect: onMoveBack,
      restoreFocus: true,
    },
  ];
  if (exportOptions) {
    const { busy, format, download } = exportOptions;
    const disabled = busy || format !== null;
    actions.unshift(
      {
        label: "Export PDF",
        icon: Download,
        disabled,
        onSelect: () => void download("pdf"),
        restoreFocus: true,
      },
      {
        label: "Export Word (.docx)",
        icon: FileText,
        disabled,
        onSelect: () => void download("docx"),
        restoreFocus: true,
      },
    );
  }

  return (
    <div className="relative shrink-0">
      {exportOptions?.format ? (
        <span
          className="pointer-events-none absolute top-0 right-0 text-foreground-muted"
          role="status"
        >
          <LoaderCircle
            aria-hidden
            className="size-2.5 motion-safe:animate-spin"
          />
          <span className="sr-only">Exporting…</span>
        </span>
      ) : null}
      <ActionMenu
        actions={actions}
        data={{
          "data-resume-job-menu": "",
          ...(exportOptions ? { "data-resume-export-menu": "" } : {}),
        }}
        label="More job actions"
        title={
          exportOptions
            ? "More job actions · Export PDF or Word (.docx)"
            : "More job actions"
        }
        width={224}
      />
    </div>
  );
}
