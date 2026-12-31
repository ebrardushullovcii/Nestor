import type { Locator, Page } from "playwright";
import { isDetachedFrameError } from "../visible-page-text";
import { type TraceCaptureInput, captures } from "./trace-bindings";
import { frameVerificationMasks } from "./verification-inputs";

const SECRET_FIELDS =
  'input[type="password"],input[name*="password" i],input[autocomplete*="password" i],input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="mfa" i],input[name*="token" i],input[name*="verification" i],input[name*="security_code" i],input[id*="security_code" i],input[name*="security-code" i],input[id*="security-code" i],input[aria-label*="security code" i],input[name="code" i],input[name="passcode" i]';

/**
 * Secret fields to mask, frame by frame. An ad frame that detaches during the
 * capture is no longer drawn, so it has nothing to mask and no longer fails
 * the capture.
 */
export async function secretFieldMasks(
  page: Page,
  includeVerification = false,
): Promise<{
  masks: Locator[];
  boxes: TraceCaptureInput["masks"];
  sensitive: boolean;
}> {
  const masks: Locator[] = [];
  const boxes: TraceCaptureInput["masks"] = [];
  let sensitive = false;
  for (const frame of page.frames()) {
    try {
      let mask = frame.locator(SECRET_FIELDS);
      if (includeVerification)
        for (const field of await frameVerificationMasks(frame))
          mask = mask.or(field);
      const fields = await mask.all();
      sensitive ||= fields.length > 0;
      for (const locator of fields) {
        const box = await locator.boundingBox();
        if (box) boxes.push(box);
      }
      masks.push(mask);
    } catch (error) {
      if (frame === page.mainFrame() || !isDetachedFrameError(frame, error))
        throw error;
    }
  }
  return { masks, boxes, sensitive };
}

/** Hidden native capture when embedded; CSS-sized Playwright capture otherwise. */
export async function captureModelPageImage(
  page: Page,
  clip?: TraceCaptureInput["clip"],
): Promise<Uint8Array> {
  return captureMaskedPageImage(page, await secretFieldMasks(page, true), clip);
}

export async function captureMaskedPageImage(
  page: Page,
  { masks, boxes }: Awaited<ReturnType<typeof secretFieldMasks>>,
  clip?: TraceCaptureInput["clip"],
): Promise<Uint8Array> {
  const viewport = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }));
  const capture = captures.get(page.context());
  const native = capture
    ? await capture(page, {
        masks: boxes,
        viewport,
        ...(clip ? { clip } : {}),
      }).catch(() => null)
    : null;
  return (
    native ??
    page.screenshot({
      type: "png",
      scale: "css",
      timeout: 0,
      caret: "initial",
      mask: masks,
      ...(clip ? { clip } : {}),
    })
  );
}
