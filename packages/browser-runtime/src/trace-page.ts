import type { Locator, Page } from "playwright";
import { isDetachedFrameError, readVisibleText } from "./visible-page-text";
import { withBrowserReadLiveness } from "./browser-read-liveness";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isVerificationCodeControl } from "@nestor/contracts";
import {
  isVerificationMailboxUrl,
  redactVerificationText,
  runTraceEnabled,
  traceArtifact,
  traceEvent,
  verificationTextRedactor,
} from "@nestor/core/run-trace";

const bindings = new WeakMap<Page, string>();
const privatePages = new WeakSet<Page>();
const verificationPages = new WeakSet<Page>();
const verificationRedactors = new WeakMap<
  Page,
  Set<(text: string) => string>
>();
/** Private pages have no retained text or pixels. */
export function markPrivateTracePage(page: Page): void {
  privatePages.add(page);
}
export function setVerificationTracePage(page: Page, active: boolean): void {
  if (active) {
    verificationPages.add(page);
    const redact = verificationTextRedactor();
    if (redact) {
      const redactors = verificationRedactors.get(page) ?? new Set();
      redactors.add(redact);
      verificationRedactors.set(page, redactors);
    }
  } else verificationPages.delete(page);
}
/** Whether stored copies of this page must be skipped now. */
export const pageTraceIsPrivate = (page: Page): boolean =>
  privatePages.has(page) ||
  verificationPages.has(page) ||
  isVerificationMailboxUrl(page.url());
export interface TraceCaptureInput {
  masks: { x: number; y: number; width: number; height: number }[];
  viewport: { width: number; height: number };
  clip?: { x: number; y: number; width: number; height: number };
}
export type TracePageCapture = (
  page: Page,
  input: TraceCaptureInput,
) => Promise<Uint8Array>;
const captures = new WeakMap<ReturnType<Page["context"]>, TracePageCapture>();
export function configureTraceCapture(
  context: ReturnType<Page["context"]>,
  capture?: TracePageCapture,
): void {
  if (capture) captures.set(context, capture);
}
export function bindTracePage(
  page: Page,
  key: string,
  capture?: TracePageCapture,
): void {
  if (capture) captures.set(page.context(), capture);
  if (runTraceEnabled()) {
    bindings.set(page, key);
  }
}

const SECRET_FIELDS =
  'input[type="password"],input[name*="password" i],input[autocomplete*="password" i],input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="mfa" i],input[name*="token" i],input[name*="verification" i],input[name*="security_code" i],input[id*="security_code" i],input[name*="security-code" i],input[id*="security-code" i],input[aria-label*="security code" i],input[name="code" i],input[name="passcode" i]';

/** Read only field metadata. The desktop also runs this in native page frames. */
export function readVisibleVerificationInputs(elements?: Element[]) {
  if (!elements) {
    elements = [];
    const collect = (root: Document | ShadowRoot) => {
      elements!.push(...root.querySelectorAll("input:not([type='hidden'])"));
      for (const element of root.querySelectorAll("*"))
        if (element.shadowRoot) collect(element.shadowRoot);
    };
    collect(document);
  }
  return elements.flatMap((element) => {
    if (
      !(element instanceof HTMLInputElement) ||
      element.getClientRects().length === 0 ||
      getComputedStyle(element).visibility === "hidden"
    )
      return [];
    return [
      {
        autocomplete: element.autocomplete,
        name: element.name,
        id: element.id,
        label: [
          element.getAttribute("aria-label"),
          ...Array.from(element.labels ?? [], (label) => label.textContent),
        ].join(" "),
        placeholder: element.placeholder,
      },
    ];
  });
}

/** A click can reveal verification before the agent reads the next form. */
async function hasVisibleVerificationInput(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    try {
      const inputs = await frame
        .locator("input:not([type='hidden'])")
        .evaluateAll(readVisibleVerificationInputs);
      if (inputs.some(isVerificationCodeControl)) return true;
    } catch (error) {
      if (frame === page.mainFrame() || !isDetachedFrameError(frame, error))
        throw error;
    }
  }
  return false;
}

/**
 * Secret fields to mask, frame by frame. An ad frame that detaches during the
 * capture is no longer drawn, so it has nothing to mask and no longer fails
 * the capture.
 */
async function secretFieldMasks(page: Page): Promise<{
  masks: Locator[];
  boxes: TraceCaptureInput["masks"];
  sensitive: boolean;
}> {
  const masks: Locator[] = [];
  const boxes: TraceCaptureInput["masks"] = [];
  let sensitive = false;
  for (const frame of page.frames()) {
    const mask = frame.locator(SECRET_FIELDS);
    try {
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
  return captureMaskedPageImage(page, await secretFieldMasks(page), clip);
}

async function captureMaskedPageImage(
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
      mask: masks,
      ...(clip ? { clip } : {}),
    })
  );
}

/** Captures the supplied Page, never a last/active tab chosen by URL. */
export function tracePage(
  page: Page,
  action: string,
  bytes?: Uint8Array,
): Promise<void> {
  // Recording must never hold the browser action or its result. In particular,
  // a navigating page or a stalled native capture must not stop the model.
  void capturePageTrace(page, action, bytes).catch(() => undefined);
  return Promise.resolve();
}

async function capturePageTrace(
  page: Page,
  action: string,
  bytes?: Uint8Array,
): Promise<void> {
  if (!runTraceEnabled()) return;
  const applicationKey = bindings.get(page) ?? null;
  const omitSnapshot = () =>
    traceEvent("page_snapshot", {
      applicationKey,
      action,
      shot: null,
      omitted: "verification privacy",
    });
  if (pageTraceIsPrivate(page)) return omitSnapshot();
  try {
    const started = Date.now();
    const redactors = verificationRedactors.get(page);
    const redact = (value: string) => {
      for (const redactKnown of redactors ?? []) value = redactKnown(value);
      return redactVerificationText(value);
    };
    // Secrets remain masked in all frames. Text collection never reads input values.
    const capture = await withBrowserReadLiveness(page, async () => {
      if (pageTraceIsPrivate(page) || (await hasVisibleVerificationInput(page)))
        return null;
      const beforeText = redactors
        ? await readVisibleText(page.locator("body"))
        : "";
      const masks = await secretFieldMasks(page);
      const image =
        bytes && !masks.sensitive
          ? bytes
          : await captureMaskedPageImage(page, masks);
      const text = await readVisibleText(page.locator("body"));
      return { text, image, beforeText };
    });
    if (pageTraceIsPrivate(page) || !capture) return omitSnapshot();
    const { text, image, beforeText } = capture;
    const visibleText = redact(text);
    // Text can be redacted by value, but an image of the echoed code cannot.
    const shot =
      text === visibleText && beforeText === redact(beforeText)
        ? traceArtifact("shots", image, "png")
        : null;
    traceEvent("page_snapshot", {
      ...(applicationKey ? { applicationKey } : {}),
      action,
      shot,
      url: redact(page.url()),
      visibleText,
      captureMs: Date.now() - started,
    });
  } catch (error) {
    if (pageTraceIsPrivate(page)) return omitSnapshot();
    traceEvent("page_snapshot_error", { applicationKey, action, error });
  }
}

/** Final evidence is collected after the outcome and before this exact tab closes. */
export async function traceFinalPage(page: Page): Promise<void> {
  if (runTraceEnabled()) await capturePageTrace(page, "final_outcome");
}

/** Optional recording wraps the existing mechanics, preserving values/errors. */
export function tracePageHands<T extends object>(page: Page, hands: T): T {
  if (!runTraceEnabled()) return hands;
  return new Proxy(hands, {
    get(target, key, receiver) {
      const method: unknown = Reflect.get(target, key, receiver);
      if (typeof method !== "function") return method;
      return (...args: unknown[]) => {
        if (key === "uploadFile")
          setImmediate(() => {
            const file = args[1];
            if (file && typeof file === "object") {
              const metadata = file as Record<string, unknown>;
              const filePath = metadata.path ?? metadata.filePath;
              let sha256: string | null = null;
              try {
                if (typeof filePath === "string")
                  sha256 = createHash("sha256")
                    .update(readFileSync(filePath))
                    .digest("hex");
              } catch {
                /* Report unavailable identity. */
              }
              if (metadata.bytes instanceof Uint8Array)
                sha256 = createHash("sha256")
                  .update(metadata.bytes)
                  .digest("hex");
              traceEvent("attachment", {
                ...(bindings.get(page)
                  ? { applicationKey: bindings.get(page) }
                  : {}),
                file: {
                  name: metadata.name,
                  mimeType: metadata.mimeType,
                  path: filePath,
                  size:
                    metadata.bytes instanceof Uint8Array
                      ? metadata.bytes.byteLength
                      : null,
                },
                sha256,
              });
            }
          });
        try {
          const value: unknown = Reflect.apply(method, target, args);
          if (
            value &&
            typeof value === "object" &&
            "then" in value &&
            typeof value.then === "function"
          )
            return Promise.resolve(value).finally(() => {
              void tracePage(page, String(key));
            });
          void tracePage(page, String(key));
          return value;
        } catch (error) {
          void tracePage(page, String(key));
          throw error;
        }
      };
    },
  });
}
