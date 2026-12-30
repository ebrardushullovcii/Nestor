import type { DesktopBrowserState, JobFinderSettings } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { SettingsRow } from "@renderer/components/settings-row";

interface SettingsRuntimeSummaryProps {
  /** The built-in browser; null until its first state arrives. */
  browser: DesktopBrowserState | null;
  settings: JobFinderSettings;
}

const STATUS_COLOR = {
  idle: "bg-foreground-muted",
  ready: "bg-(--success-text)",
  active: "bg-(--info-text)",
  waiting: "bg-(--warning-text)",
};

function describeBrowser(browser: DesktopBrowserState | null): {
  status: string;
  tone: keyof typeof STATUS_COLOR;
  detail: string;
} {
  switch (browser?.phase) {
    case "ready":
      return browser.presentation === "minimized"
        ? {
            status: "Hidden",
            tone: "idle",
            detail: "Ready to open from Browser.",
          }
        : { status: "Ready", tone: "ready", detail: "Open and idle." };
    case "working":
      return {
        status: "Working",
        tone: "active",
        detail: browser.activity ?? "Working on a search or an application.",
      };
    case "needs_you":
      return {
        status: "Needs you",
        tone: "waiting",
        detail: "A page is waiting for you in the browser.",
      };
    case "pausing":
      return {
        status: "Pausing",
        tone: "active",
        detail: "Browser work is pausing.",
      };
    case "paused":
      return {
        status: "Paused",
        tone: "idle",
        detail: "Browser work is paused until you resume it.",
      };
    case "closing":
      return {
        status: "Closing",
        tone: "active",
        detail: "The browser is closing.",
      };
    case "closed":
      return {
        status: "Not open",
        tone: "idle",
        detail: "It opens when a search or an application needs it.",
      };
    default:
      return {
        status: "Checking…",
        tone: "idle",
        detail: "Waiting for the browser’s current state.",
      };
  }
}

function getApplySafeguardCopy(usesOriginalResume: boolean): {
  title: string;
  description: string;
} {
  return usesOriginalResume
    ? {
        title: "Original resume required",
        description:
          "Job Finder uses the exact imported resume only while that file is still available and unchanged. Sending follows the mode you choose under Applying.",
      }
    : {
        title: "Resume checked before applying",
        description:
          "Job Finder checks the resume selected for each job. Original files keep their format; generated resumes use the approved version. Sending follows the mode you choose under Applying.",
      };
}

/** The built-in browser now, and the rule for the next application. */
export function SettingsRuntimeSummary({
  browser,
  settings,
}: SettingsRuntimeSummaryProps) {
  const browserStatus = describeBrowser(browser);
  const applySafeguardCopy = getApplySafeguardCopy(
    settings.resumeApplicationMode === "original_resume",
  );
  return (
    <>
      <SettingsRow
        control={
          <span className="inline-flex items-center gap-1.5 text-(length:--text-small) text-foreground-soft">
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                STATUS_COLOR[browserStatus.tone],
              )}
            />
            {browserStatus.status}
          </span>
        }
        description={browserStatus.detail}
        label="Built-in browser"
      />
      <SettingsRow
        control={null}
        description={applySafeguardCopy.description}
        label={applySafeguardCopy.title}
      />
    </>
  );
}
