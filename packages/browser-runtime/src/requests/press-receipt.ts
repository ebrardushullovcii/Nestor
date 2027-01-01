import type { JSHandle, Locator } from "playwright";

/**
 * What became of one press inside the page, read in the pressed control's
 * own document so an embedded application form answers for itself.
 *
 * An embedded Greenhouse form on databricks.com (applications 436, 540 and
 * 872) answered three presses of "Submit application" with no request, no
 * message and no change, while the same form sent its reCAPTCHA check and
 * application within 0.1 s of a press in a plain browser. The press facts
 * could not say whether the click ever reached the button, nor show the
 * text the form's own frame displayed after it.
 */
export interface PressReceipt {
  /** The pressed control, or something inside it, received the click. */
  readonly reached: boolean;
  /** The page's own script cancelled the click's default action. */
  readonly defaultPrevented: boolean;
  /** The control's form fired its submit event. */
  readonly submitted: boolean;
  /** Origin of the frame holding the control, when it is not the top page. */
  readonly frameOrigin: string | null;
  /** Visible text of that frame after the press. */
  readonly frameText: string | null;
}

interface ArmedReceipt {
  /** Stops listening and says what the press did, read after it finished. */
  stop: () => {
    reached: boolean;
    defaultPrevented: boolean;
    submitted: boolean;
  };
}

const FRAME_TEXT_LIMIT = 4_000;

/**
 * Starts listening, without changing anything the press does: capture
 * listeners on the control's own window that only read the events. Returns
 * the reader, or null when the control could not be reached.
 */
export async function armPressReceipt(
  locator: Locator,
): Promise<(() => Promise<PressReceipt | null>) | null> {
  let handle: JSHandle<ArmedReceipt>;
  try {
    handle = await locator.evaluateHandle(
      (node): ArmedReceipt => {
        const view = node.ownerDocument.defaultView ?? window;
        const form =
          node instanceof HTMLButtonElement || node instanceof HTMLInputElement
            ? node.form
            : node.closest("form");
        const clicks: Event[] = [];
        let submitted = false;
        const onClick = (event: Event) => {
          if (event.composedPath().includes(node)) clicks.push(event);
        };
        const onSubmit = (event: Event) => {
          if (!form || event.target === form) submitted = true;
        };
        view.addEventListener("click", onClick, true);
        view.addEventListener("submit", onSubmit, true);
        return {
          stop: () => {
            view.removeEventListener("click", onClick, true);
            view.removeEventListener("submit", onSubmit, true);
            return {
              reached: clicks.length > 0,
              // Read now, after every listener of the click has run.
              defaultPrevented: clicks.some((click) => click.defaultPrevented),
              submitted,
            };
          },
        };
      },
      undefined,
      // The control was observed a moment ago; one that is gone has no receipt.
      { timeout: 1_000 },
    );
  } catch {
    return null;
  }
  return async () => {
    try {
      return await handle.evaluate((armed, limit): PressReceipt => {
        const pressed = armed.stop();
        const framed = window !== window.top;
        return {
          ...pressed,
          frameOrigin: framed ? location.origin : null,
          frameText: framed
            ? (document.body?.innerText ?? "")
                .replace(/\n{3,}/gu, "\n\n")
                .trim()
                .slice(0, limit)
            : null,
        };
      }, FRAME_TEXT_LIMIT);
    } catch {
      // The document the control lived in is gone: the press navigated it.
      return null;
    } finally {
      await handle.dispose().catch(() => undefined);
    }
  };
}

/** The receipt in words for the model, facts only. */
export function describePressReceipt(
  receipt: PressReceipt | null,
  label: string,
): string {
  if (!receipt) return "";
  const where = receipt.frameOrigin
    ? ` in the embedded frame from ${receipt.frameOrigin}`
    : "";
  const lines = [
    receipt.reached
      ? `The click reached "${label}"${where}.${receipt.defaultPrevented ? " The page's own script took the press over: it cancelled the browser's default action for the click." : ""}${receipt.submitted ? " Its form fired its submit event." : ""}`
      : `The click did not reach "${label}"${where}: something else at that point on the screen received it.`,
  ];
  if (receipt.frameText)
    lines.push(
      `Text of that embedded frame after the press:\n${receipt.frameText}`,
    );
  return lines.join("\n");
}
