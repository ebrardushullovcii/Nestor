import type { Frame, Locator, Page } from "playwright";
import { isDetachedFrameError, readVisibleText } from "./visible-page-text";
import { withBrowserReadLiveness } from "./browser-read-liveness";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isVerificationCodeControl } from "@nestor/contracts";
import {
  hasRememberedVerificationSecrets,
  isVerificationMailboxUrl,
  redactVerificationText,
  runTraceEnabled,
  traceArtifact,
  traceEvent,
  verificationHistoryIsPrivate,
  verificationTextRedactor,
  wasObservedInPrivateMailbox,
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
const POST_MAILBOX_TEXT_INPUTS =
  "input:not([type='hidden']):not([type='checkbox']):not([type='radio']):not([type='button']):not([type='submit']):not([type='reset']):not([type='file']):not([type='range']):not([type='color']), textarea";

/** Read only field metadata. The desktop also runs this in native page frames. */
export function readVisibleVerificationInputs(elements?: Element[]) {
  const selector = "input:not([type='hidden'])";
  if (!elements) {
    const inputs: Element[] = [];
    const collect = (root: Document | ShadowRoot) => {
      inputs.push(...root.querySelectorAll(selector));
      for (const element of root.querySelectorAll("*"))
        if (element.shadowRoot) collect(element.shadowRoot);
    };
    collect(document);
    elements = inputs;
  }
  const visible = (element: Element): element is HTMLInputElement =>
    element instanceof HTMLInputElement &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== "hidden";
  const referencedText = (element: Element) => {
    const root = element.getRootNode();
    if (!(root instanceof Document || root instanceof ShadowRoot)) return "";
    return (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/u)
      .map((id) => root.getElementById(id)?.textContent)
      .join(" ");
  };
  const labelOf = (element: HTMLInputElement) =>
    [
      element.getAttribute("aria-label"),
      referencedText(element),
      ...Array.from(element.labels ?? [], (label) => label.textContent),
    ].join(" ");
  const short = (element: HTMLInputElement) =>
    ["text", "tel", "number", "password"].includes(element.type) &&
    (element.maxLength === 1 ||
      ["numeric", "decimal"].includes(element.inputMode) ||
      /\b(?:character|digit)\s+\d+\s+of\s+\d+\b/iu.test(labelOf(element)));
  const formControl = `${selector}, textarea, select, [contenteditable='true'], [role='combobox'], [role='checkbox'], [role='radio']`;
  const belongsToAnotherField = (node: Element, peers: Element[]) =>
    node.matches(formControl) ||
    !!node.querySelector(formControl) ||
    (node instanceof HTMLLabelElement &&
      node.control !== null &&
      !peers.includes(node.control));
  const promptText = (node: Node): string => {
    if (node instanceof Text) return node.data.trim();
    if (
      !(node instanceof HTMLElement) ||
      node.matches(
        "script, style, template, [hidden], [aria-hidden='true'], [aria-live], [role='alert'], [role='status']",
      )
    )
      return "";
    const { display, visibility } = getComputedStyle(node);
    return display === "none" || visibility === "hidden"
      ? ""
      : node.innerText.trim();
  };
  const precedingPrompt = (group: Element, peers: Element[]) => {
    for (let node = group.previousSibling; node; node = node.previousSibling) {
      if (node instanceof Element && belongsToAnotherField(node, peers)) break;
      const text = promptText(node);
      if (text && text !== "*") return text;
    }
    return "";
  };
  const groups = new Map<
    Element,
    { prompt: string; segmented: boolean; hasOneTimeCode: boolean } | null
  >();
  return elements.flatMap((element, index) => {
    if (!visible(element)) return [];
    const groupLabels: string[] = [];
    let groupedShortInputs = false;
    let verificationCodeBox = false;
    if (short(element)) {
      for (
        let parent = element.parentElement;
        parent && parent !== document.body;
        parent = parent.parentElement
      ) {
        let group = groups.get(parent);
        if (group === undefined) {
          const peers = Array.from(parent.querySelectorAll(selector)).filter(
            visible,
          );
          // Crossing into a larger form must not extend a code group.
          if (
            !peers.every(short) ||
            Array.from(parent.children).some((child) => {
              const count = peers.filter((peer) => child.contains(peer)).length;
              return count > 1 && count < peers.length;
            })
          ) {
            groups.set(parent, null);
            break;
          }
          const segmented = peers.length > 1;
          const prompt = [
            parent.getAttribute("aria-label"),
            referencedText(parent),
            segmented ? precedingPrompt(parent, peers) : "",
            ...Array.from(parent.childNodes, (node) =>
              node instanceof Element && belongsToAnotherField(node, peers)
                ? ""
                : promptText(node),
            ),
            ...(segmented ? peers.map(referencedText) : []),
          ]
            .join(" ")
            .trim();
          group = {
            prompt,
            segmented,
            hasOneTimeCode:
              segmented &&
              peers.some((peer) =>
                peer.autocomplete.split(/\s+/u).includes("one-time-code"),
              ),
          };
          groups.set(parent, group);
        }
        if (group === null) break;
        verificationCodeBox ||= group.hasOneTimeCode;
        if (group.prompt) {
          groupLabels.push(group.prompt);
          groupedShortInputs ||= group.segmented;
        }
      }
    }
    return [
      {
        index,
        autocomplete: element.autocomplete,
        name: element.name,
        id: element.id,
        label: labelOf(element),
        placeholder: element.placeholder,
        maxLength: element.maxLength,
        groupLabel: groupLabels.join(" "),
        groupedShortInputs,
        verificationCodeBox,
      },
    ];
  });
}

async function frameVerificationMasks(frame: Frame): Promise<Locator[]> {
  const fields = frame.locator("input:not([type='hidden'])");
  const inputs = await fields.evaluateAll(readVisibleVerificationInputs);
  return inputs
    .filter(isVerificationCodeControl)
    .map(({ index }) => fields.nth(index));
}

/** A click can reveal verification before the agent reads the next form. */
export async function verificationInputMasks(page: Page): Promise<Locator[]> {
  const masks: Locator[] = [];
  const frames = typeof page.frames === "function" ? page.frames() : [];
  for (const frame of frames) {
    try {
      masks.push(...(await frameVerificationMasks(frame)));
    } catch (error) {
      if (frame === page.mainFrame() || !isDetachedFrameError(frame, error))
        throw error;
    }
  }
  return masks;
}

/**
 * Secret fields to mask, frame by frame. An ad frame that detaches during the
 * capture is no longer drawn, so it has nothing to mask and no longer fails
 * the capture.
 */
async function secretFieldMasks(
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

async function hasVisiblePostMailboxTextInput(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue;
    try {
      const visible = await frame.evaluate((selector) => {
        const isVisible = (el: Element): boolean => {
          if (el.getClientRects().length === 0) return false;
          const ownStyle = getComputedStyle(el);
          if (
            ownStyle.display === "none" ||
            ownStyle.visibility === "hidden" ||
            ownStyle.opacity === "0"
          )
            return false;
          for (
            let node: Node | null =
              el.parentElement ?? el.getRootNode();
            node;
            node =
              node instanceof ShadowRoot
                ? node.host
                : node instanceof Element
                  ? node.parentElement ?? node.getRootNode()
                  : null
          ) {
            if (node instanceof Document) break;
            if (node instanceof ShadowRoot) continue;
            if (!(node instanceof Element)) break;
            const style = getComputedStyle(node);
            if (style.display === "none" || style.opacity === "0")
              return false;
          }
          return true;
        };
        const check = (root: Document | ShadowRoot): boolean => {
          for (const el of root.querySelectorAll(selector)) {
            if (isVisible(el)) return true;
          }
          for (const el of root.querySelectorAll("*")) {
            if (el.shadowRoot && check(el.shadowRoot)) return true;
          }
          return false;
        };
        return check(document);
      }, POST_MAILBOX_TEXT_INPUTS);
      if (visible) return true;
    } catch (error) {
      if (frame === page.mainFrame() || !isDetachedFrameError(frame, error))
        return true;
    }
  }
  return false;
}

async function watchTransientPostMailboxInputs(
  page: Page,
): Promise<() => Promise<boolean>> {
  const watchId = `w_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const watchedFrames: Frame[] = [];
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue;
    const attached = await frame
      .evaluate(
        ({ id, selector }) => {
          type WatchEntry = {
            seen: boolean;
            observers: MutationObserver[];
            observeRoot: (root: Document | ShadowRoot) => void;
          };
          const host = globalThis as unknown as {
            __nestorInputWatches?: Map<string, WatchEntry>;
            __nestorOrigAttachShadow?: typeof Element.prototype.attachShadow;
          };
          const map = (host.__nestorInputWatches ??= new Map());
          const isVisible = (el: Element): boolean => {
            if (el.getClientRects().length === 0) return false;
            const ownStyle = getComputedStyle(el);
            if (
              ownStyle.display === "none" ||
              ownStyle.visibility === "hidden" ||
              ownStyle.opacity === "0"
            )
              return false;
            for (
              let node: Node | null = el.parentElement ?? el.getRootNode();
              node;
              node =
                node instanceof ShadowRoot
                  ? node.host
                  : node instanceof Element
                    ? node.parentElement ?? node.getRootNode()
                    : null
            ) {
              if (node instanceof Document) break;
              if (node instanceof ShadowRoot) continue;
              if (!(node instanceof Element)) break;
              const style = getComputedStyle(node);
              if (style.display === "none" || style.opacity === "0")
                return false;
            }
            return true;
          };
          const hasVisibleInput = (node: Node): boolean => {
            if (!(node instanceof Element)) return false;
            if (node.matches(selector) && isVisible(node)) return true;
            for (const el of node.querySelectorAll(selector)) {
              if (isVisible(el)) return true;
            }
            if (node.shadowRoot) {
              for (const el of node.shadowRoot.querySelectorAll(selector)) {
                if (isVisible(el)) return true;
              }
            }
            return false;
          };
          const matchesAddedInput = (node: Node): boolean => {
            if (!(node instanceof Element)) return false;
            if (node.matches(selector)) return true;
            if (node.querySelector(selector)) return true;
            if (node.shadowRoot?.querySelector(selector)) return true;
            for (const el of node.querySelectorAll("*")) {
              if (el.shadowRoot?.querySelector(selector)) return true;
            }
            return false;
          };
          const observeRoot = (root: Document | ShadowRoot) => {
            const observer = new MutationObserver((records) => {
              for (const rec of records) {
                if (rec.type === "attributes") {
                  if (hasVisibleInput(rec.target)) {
                    entry.seen = true;
                    return;
                  }
                } else if (rec.type === "childList") {
                  for (const added of rec.addedNodes) {
                    if (matchesAddedInput(added)) {
                      entry.seen = true;
                      return;
                    }
                  }
                }
              }
            });
            observer.observe(root, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ["style", "class", "hidden", "type"],
            });
            entry.observers.push(observer);
            for (const el of root.querySelectorAll("*")) {
              if (el.shadowRoot) observeRoot(el.shadowRoot);
            }
          };
          const entry: WatchEntry = { seen: false, observers: [], observeRoot };
          observeRoot(document);
          if (!host.__nestorOrigAttachShadow) {
            const orig = Reflect.get(Element.prototype, "attachShadow") as (
              this: Element,
              init: ShadowRootInit,
            ) => ShadowRoot;
            host.__nestorOrigAttachShadow = orig;
            Reflect.set(
              Element.prototype,
              "attachShadow",
              function (this: Element, init: ShadowRootInit): ShadowRoot {
                const shadow = Reflect.apply(orig, this, [init]);
                for (const active of map.values()) {
                  if (init.mode === "open") active.observeRoot(shadow);
                  else active.seen = true;
                }
                return shadow;
              },
            );
          }
          map.set(id, entry);
          return true;
        },
        { id: watchId, selector: POST_MAILBOX_TEXT_INPUTS },
      )
      .catch(() => false);
    if (attached) watchedFrames.push(frame);
  }
  return async () => {
    let seen = false;
    for (const frame of watchedFrames) {
      if (frame.isDetached()) continue;
      const frameSeen = await frame
        .evaluate((id) => {
          type WatchEntry = {
            seen: boolean;
            observers: MutationObserver[];
            observeRoot: (root: Document | ShadowRoot) => void;
          };
          const host = globalThis as unknown as {
            __nestorInputWatches?: Map<string, WatchEntry>;
            __nestorOrigAttachShadow?: typeof Element.prototype.attachShadow;
          };
          const map = host.__nestorInputWatches;
          const entry = map?.get(id);
          if (!entry) return false;
          for (const observer of entry.observers) observer.disconnect();
          map?.delete(id);
          if (map && map.size === 0 && host.__nestorOrigAttachShadow) {
            Reflect.set(
              Element.prototype,
              "attachShadow",
              host.__nestorOrigAttachShadow,
            );
            delete host.__nestorOrigAttachShadow;
          }
          return entry.seen;
        }, watchId)
        .catch(() => true);
      if (frameSeen) seen = true;
    }
    return seen;
  };
}

/** Hidden native capture when embedded; CSS-sized Playwright capture otherwise. */
export async function captureModelPageImage(
  page: Page,
  clip?: TraceCaptureInput["clip"],
): Promise<Uint8Array> {
  return captureMaskedPageImage(page, await secretFieldMasks(page, true), clip);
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
    const hasSecretVisibleInput = async (): Promise<boolean> => {
      if (
        !verificationHistoryIsPrivate() &&
        !hasRememberedVerificationSecrets() &&
        (redactors?.size ?? 0) === 0
      )
        return false;
      for (const frame of page.frames()) {
        if (frame.isDetached()) continue;
        const values = await frame
          .evaluate(() => {
            const found: string[] = [];
            const collect = (root: Document | ShadowRoot) => {
              for (const el of root.querySelectorAll(
                "input:not([type='hidden']), textarea",
              )) {
                if (el.getClientRects().length === 0) continue;
                const val =
                  el instanceof HTMLInputElement ||
                  el instanceof HTMLTextAreaElement
                    ? el.value
                    : "";
                if (val.length > 0) found.push(val);
              }
              for (const el of root.querySelectorAll("*")) {
                if (el.shadowRoot) collect(el.shadowRoot);
              }
            };
            collect(document);
            return found;
          })
          .catch(() => [] as string[]);
        if (
          values.some(
            (value) =>
              redact(value) !== value || wasObservedInPrivateMailbox(value),
          )
        )
          return true;
      }
      return false;
    };
    // Secrets remain masked in all frames. Text collection never reads input values.
    const capture = await withBrowserReadLiveness(page, async () => {
      if (
        pageTraceIsPrivate(page) ||
        (await verificationInputMasks(page)).length
      )
        return null;
      const beforeSecretInVisibleInput = await hasSecretVisibleInput();
      const beforeText = redactors
        ? await readVisibleText(page.locator("body"))
        : "";
      const maskAllTextInputs =
        verificationHistoryIsPrivate() ||
        hasRememberedVerificationSecrets() ||
        (redactors?.size ?? 0) > 0;
      const beforeVisiblePostMailboxInput = maskAllTextInputs
        ? await hasVisiblePostMailboxTextInput(page)
        : false;
      const masks = await secretFieldMasks(page);
      const stopTransientWatch =
        maskAllTextInputs &&
        !beforeVisiblePostMailboxInput &&
        !beforeSecretInVisibleInput
          ? await watchTransientPostMailboxInputs(page)
          : null;
      let image: Uint8Array | null = null;
      let transientInputSeen = false;
      try {
        image =
          beforeVisiblePostMailboxInput || beforeSecretInVisibleInput
            ? null
            : bytes && !masks.sensitive && !maskAllTextInputs
              ? bytes
              : await captureMaskedPageImage(page, masks);
      } finally {
        if (stopTransientWatch)
          transientInputSeen = await stopTransientWatch();
      }
      const text = await readVisibleText(page.locator("body"));
      if ((await verificationInputMasks(page)).length) return null;
      const afterSecretInVisibleInput =
        beforeSecretInVisibleInput ||
        beforeVisiblePostMailboxInput ||
        transientInputSeen ||
        (maskAllTextInputs && (await hasVisiblePostMailboxTextInput(page))) ||
        (await hasSecretVisibleInput());
      return {
        text,
        image,
        beforeText,
        secretInVisibleInput: afterSecretInVisibleInput,
      };
    });
    if (pageTraceIsPrivate(page) || !capture) return omitSnapshot();
    const { text, image, beforeText, secretInVisibleInput } = capture;
    const visibleText = redact(text);
    // Text can be redacted by value, but an image of the echoed code cannot.
    const shot =
      image &&
      !secretInVisibleInput &&
      text === visibleText &&
      beforeText === redact(beforeText)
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
