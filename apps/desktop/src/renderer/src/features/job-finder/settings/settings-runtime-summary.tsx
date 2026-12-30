import type { DesktopBrowserState, JobFinderSettings } from "@nestor/contracts";
import { StatusBadge } from "../shared/status-badge";
import type { BadgeTone } from "../shared/job-finder-types";
import { SettingsRow } from "@renderer/components/settings-row";

interface SettingsRuntimeSummaryProps {
  /** The built-in browser; null until its first state arrives. */
  browser: DesktopBrowserState | null;
  settings: JobFinderSettings;
}

function describeBrowser(browser: DesktopBrowserState | null): {
  status: string;
  tone: BadgeTone;
  detail: string;
} {
  switch (browser?.phase) {
    case "ready":
      return { status: "Ready", tone: "positive", detail: "Open and idle." };
    case "working":
      return {
        status: "Working",
        tone: "active",
        detail: browser.activity ?? "Working on a search or an application.",
      };
    case "needs_you":
      return {
        status: "Needs you",
        tone: "warning",
        detail: "A page is waiting for you in the browser.",
      };
    case "pausing":
    case "paused":
      return {
        status: "Paused",
        tone: "muted",
        detail: "Browser work is paused until you resume it.",
      };
    default:
      // Closed, closing, or not read yet: the browser opens when a search or
      // an application needs it.
      return {
        status: "Not open",
        tone: "muted",
        detail: "It opens when a search or an application needs it.",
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
          <StatusBadge tone={browserStatus.tone}>
            {browserStatus.status}
          </StatusBadge>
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
