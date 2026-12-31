import type { ApplicationRow } from "@nestor/contracts";
import { HintTip } from "@renderer/components/ui/tooltip";
import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router-dom";

export function SubmissionLink({ row }: { row: ApplicationRow }) {
  const label =
    [row.company, row.title].filter(Boolean).join(" · ") || "Application";
  const lastWord = label.trimEnd().lastIndexOf(" ") + 1;
  return (
    <HintTip content="Open submission record in Applications">
      <Link
        className="group block min-h-6 w-fit max-w-full rounded-(--radius-small) py-0.5 text-sm font-medium wrap-break-word text-foreground underline-offset-2 hover:text-primary hover:underline focus-visible:text-primary focus-visible:underline focus-ring"
        to={`/job-finder/applications?jobId=${row.jobId}`}
      >
        {label.slice(0, lastWord)}
        {/* Move the final word and arrow together. A very long word can
            still wrap inside the pair, with the arrow on its last line. */}
        <span className="inline-flex max-w-full items-end gap-1 align-bottom">
          <span className="min-w-0 wrap-anywhere group-hover:underline group-focus-visible:underline">
            {label.slice(lastWord)}
          </span>
          <span aria-hidden className="inline-flex h-lh shrink-0 items-center">
            <ArrowUpRight className="size-3.5 text-foreground-muted group-hover:text-primary group-focus-visible:text-primary" />
          </span>
        </span>
      </Link>
    </HintTip>
  );
}
