import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { OpenApplicationResult } from "@nestor/contracts";

/**
 * Reopen an exact native form without running Apply. A null result means
 * the attempt moved on. A non-retained result permits opening the address
 * only when no restorable form existed to begin with.
 */
export async function openSavedApplicationForm(
  browser: Pick<
    BrowserSessionRuntime,
    "getApplicationPageState" | "reopenApplicationPage"
  >,
  key: string,
  stillWaiting: () => boolean,
  questionOnly: boolean,
): Promise<Omit<OpenApplicationResult, "opened"> | null> {
  if (!browser.getApplicationPageState || !browser.reopenApplicationPage)
    return { retained: false };
  let page = await browser.getApplicationPageState("target_site", key);
  if (!stillWaiting() || page.resultId !== key) return null;
  const hadForm = page.state !== "needs_preparing";
  if (hadForm) {
    page = await browser.reopenApplicationPage("target_site", key);
    if (!stillWaiting() || page.resultId !== key) return null;
  }
  if (page.state === "open" && !page.reason)
    return {
      retained: true,
      ...(page.reopenedStep ? { reopenedStep: page.reopenedStep } : {}),
    };
  if (page.reason === "application_finished") return null;
  if (page.reason === "attachment_unavailable")
    throw new Error(
      "The saved attachment is unavailable. Prepare the application again.",
    );
  if (page.reason === "form_changed")
    throw new Error(
      "The employer’s form changed. Prepare the application again.",
    );
  if (page.reason === "reopen_failed" || page.state !== "needs_preparing")
    throw new Error("Could not reopen the saved form. Try opening it again.");
  if (
    !hadForm &&
    (page.reason === "no_snapshot" ||
      (questionOnly && page.reason === "unsupported_form"))
  )
    return { retained: false };
  throw new Error(
    "This form could not be restored. Prepare the application again.",
  );
}
