import {
  describeFailure,
  plainBrowserFailureText,
  plainRecordedJobFinderText,
} from "../shared/notices/describe-failure";
import type { BadgeTone } from "../shared/job-finder-types";
import type { ActivityStatus } from "./activity-item-type";
export function tone(status: ActivityStatus): BadgeTone {
  if (status === "running") return "active";
  if (status === "done") return "positive";
  // A run that failed can be tried again: amber, not red.
  if (status === "failed") return "warning";
  return "muted";
}

/**
 * Recorded failure text in the words Activity shows: browser-automation and
 * Chromium wording (`page.goto: net::ERR_*`), stack traces and IPC wrappers
 * become one plain sentence, and any remaining address reads as its site.
 */
export function plainDetail(
  value: string | null | undefined,
  fallback: string,
): string {
  // Recorded messages name the settings tab by its old short name; say the
  // tab the person will actually find. Also soften internal phrasing like
  // "The browser agent did not finish reading this vacancy."
  const text = plainRecordedJobFinderText(value?.trim() ?? "")
    .replace(
      /\bSettings\s*(?:>|›|→)\s*AI\b(?!\s*behavior)/gu,
      "Settings › AI behavior",
    )
    .replace(
      /^The browser agent did not finish reading this vacancy\.?$/iu,
      "Couldn’t finish reading this listing",
    );
  if (!text) return fallback;
  const browser = plainBrowserFailureText(text);
  if (browser.technicalDetails) return browser.message;
  if (/\n\s+at\s|\bError invoking remote method\b/u.test(text))
    return describeFailure(text, { unknownSentence: fallback }).userMessage;
  return text.replace(
    /https?:\/\/([^/\s"')]+)[^\s"')]*/gu,
    (_url, host: string) => host.replace(/^www\./u, ""),
  );
}

export function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}
