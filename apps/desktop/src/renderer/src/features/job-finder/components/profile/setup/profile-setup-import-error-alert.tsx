import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { getJobFinderScrollBehavior } from "../../../lib/job-finder-scroll-behavior";
import {
  resolveJobFinderRevealChromeMode,
  resolveJobFinderRevealClearancePx,
  revealBelowShellHeader,
} from "../../../lib/job-finder-scroll-reveal";

const KEPT_RESUME_SENTENCE = /\s*Your current resume is unchanged\.\s*/u;

/**
 * The rejection sentence plus, when a working resume is still in use, which
 * file that is. The generic "Your current resume is unchanged." sentence is
 * replaced by the named file so the retention is said once, not twice.
 */
export function describeRejectedImport(
  message: string,
  keptResumeFileName: string | null,
): { message: string; kept: string | null } {
  const trimmed = message.trim();
  const keptName = keptResumeFileName?.trim() || null;
  if (!keptName) {
    return { message: trimmed, kept: null };
  }
  return {
    message: trimmed.replace(KEPT_RESUME_SENTENCE, " ").trim(),
    kept: `Your current resume, ${keptName}, is still in use.`,
  };
}

/**
 * Brings a freshly shown alert fully into view once. The alert mounts again
 * for every attempt (it is hidden while an import runs), so a repeated
 * rejection with the same words is revealed again; ordinary re-renders while
 * the person edits never move the page.
 */
export function revealArrivedAlert(element: HTMLElement): void {
  const view = element.ownerDocument.defaultView;
  if (!view) {
    return;
  }
  const rect = element.getBoundingClientRect();
  const clearancePx = resolveJobFinderRevealClearancePx(
    resolveJobFinderRevealChromeMode(view.innerWidth),
  );
  if (rect.top < clearancePx) {
    revealBelowShellHeader(element, view);
    return;
  }
  if (rect.bottom > view.innerHeight && typeof element.scrollIntoView === "function") {
    element.scrollIntoView({
      behavior: getJobFinderScrollBehavior(view),
      block: "center",
    });
  }
}

export function ProfileSetupImportErrorAlert(props: {
  actions?: ReactNode;
  className?: string;
  /** The file a failed replacement left in place, when there is one. */
  keptResumeFileName?: string | null;
  message: string;
  onDismiss?: (() => void) | undefined;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { message, kept } = describeRejectedImport(
    props.message,
    props.keptResumeFileName ?? null,
  );

  useEffect(() => {
    if (ref.current) {
      revealArrivedAlert(ref.current);
    }
    // Only a new rejection reveals: a mount (each attempt) or new words.
  }, [props.message]);

  return (
    <div
      className={cn(
        "flex flex-wrap items-start justify-between gap-x-4 gap-y-2 rounded-(--radius-field) border border-(--surface-panel-border) border-l-2 border-l-(--warning-border) bg-(--surface-well) p-3 text-sm leading-6 text-foreground scroll-mt-4 sm:scroll-mt-[4rem] xl:scroll-mt-[4rem]",
        props.className,
      )}
      data-profile-setup-import-error
      ref={ref}
      role="alert"
    >
      <div className="flex min-w-0 flex-1 basis-80 items-start gap-2">
        <span
          aria-hidden="true"
          className="mt-2 size-1.5 shrink-0 rounded-full bg-(--warning-text)"
        />
        <div className="grid min-w-0 flex-1 gap-1">
          <p>{message}</p>
          {kept ? (
            <p
              className="font-medium text-foreground-soft"
              data-profile-setup-import-kept-resume
            >
              {kept}
            </p>
          ) : null}
        </div>
      </div>
      {props.actions || props.onDismiss ? (
        <div className="flex shrink-0 items-center gap-2">
          {props.actions}
          {props.onDismiss ? (
            <Button
              aria-label="Dismiss import error"
              onClick={props.onDismiss}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <X className="size-4" />
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
