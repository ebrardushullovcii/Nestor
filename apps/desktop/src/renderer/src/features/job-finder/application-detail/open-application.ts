import type { OpenApplicationResult } from "@nestor/contracts";

export function openedApplicationMessage(
  result: OpenApplicationResult,
): string {
  if (result.reopenedStep) {
    const { current, saved } = result.reopenedStep;
    return `Answers restored. The site opened at step ${current.index} of ${current.total}. You left off at step ${saved.index}.`;
  }
  return result.retained
    ? "Opened the application page"
    : "The earlier page is gone. Opened the application URL.";
}

/**
 * Shows the retained form or its URL, without starting preparation or
 * changing the application's state or mode.
 */
export async function openPreparedApplication(
  id: number,
  showToast: (toast: { title: string; tone?: "warning" }) => void,
): Promise<boolean> {
  const target = { id };
  const done = await window.nestor.jobFinder.openApplication(target);
  if (!done.opened) return false;
  showToast({
    title: openedApplicationMessage(done),
  });
  return true;
}
