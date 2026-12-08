import type { Frame, Locator, Page } from "playwright";
import { isDetachedFrameError, readVisibleText } from "./visible-page-text";
import { withBrowserReadLiveness } from "./browser-read-liveness";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isVerificationCodeControl } from "@nestor/contracts";
import {
  hasRememberedVerificationSecrets,
  isVerificationMailboxUrl,
  mailboxTextRedactor,
  redactObservedMailboxText,
  redactVerificationText,
  runTraceEnabled,
  traceArtifact,
  traceEvent,
  verificationHistoryIsPrivate,
  verificationTextRedactor,
  wasObservedInPrivateMailbox,
  type MailboxTextRedactor,
} from "@nestor/core/run-trace";

const bindings = new WeakMap<Page, string>();
const privatePages = new WeakSet<Page>();
const verificationPages = new WeakSet<Page>();
const activeSecretWrites = new WeakMap<Page, number>();
const verificationRedactors = new WeakMap<
  Page,
  Set<(text: string) => string>
>();
const mailboxRedactors = new WeakMap<Page, Set<MailboxTextRedactor>>();
const SECRET_WRITE_ACTIONS = new Set([
  "fillText",
  "typeKeys",
  "pressKey",
  "type",
  "fill_fields",
]);

function attachCurrentVerificationRedactor(page: Page): void {
  const redact = verificationTextRedactor();
  if (!redact) return;
  const redactors = verificationRedactors.get(page) ?? new Set();
  redactors.add(redact);
  verificationRedactors.set(page, redactors);
}

function attachCurrentMailboxRedactor(page: Page): void {
  const redactor = mailboxTextRedactor();
  if (!redactor) return;
  const redactors = mailboxRedactors.get(page) ?? new Set();
  redactors.add(redactor);
  mailboxRedactors.set(page, redactors);
}

/** Private pages (such as mailbox tabs) have no retained text or pixels. */
export function markPrivateTracePage(page: Page): void {
  privatePages.add(page);
}
export function setVerificationTracePage(page: Page, active: boolean): void {
  if (active) {
    verificationPages.add(page);
    attachCurrentVerificationRedactor(page);
    attachCurrentMailboxRedactor(page);
  } else verificationPages.delete(page);
}
/** Whether stored copies of this tab must be skipped now (tab-scoped). */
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
    attachCurrentMailboxRedactor(page);
  }
}

const SECRET_FIELDS =
  'input[type="password"],input[name*="password" i],input[autocomplete*="password" i],input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="mfa" i],input[name*="token" i],input[name*="verification" i],input[name*="security_code" i],input[id*="security_code" i],input[name*="security-code" i],input[id*="security-code" i],input[aria-label*="security code" i],input[name="code" i],input[name="passcode" i]';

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
  const labelOf = (element: HTMLInputElement) => {
    const labelTexts: Array<string | null | undefined> = [
      element.getAttribute("aria-label"),
      referencedText(element),
    ];
    if (element.labels) {
      for (let index = 0; index < element.labels.length; index += 1) {
        labelTexts.push(element.labels[index]?.textContent);
      }
    }
    return labelTexts.join(" ");
  };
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
          const childPromptParts: string[] = [];
          for (let index = 0; index < parent.childNodes.length; index += 1) {
            const node = parent.childNodes[index]!;
            childPromptParts.push(
              node instanceof Element && belongsToAnotherField(node, peers)
                ? ""
                : promptText(node),
            );
          }
          const prompt = [
            parent.getAttribute("aria-label"),
            referencedText(parent),
            segmented ? precedingPrompt(parent, peers) : "",
            ...childPromptParts,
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
      caret: "initial",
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
    if (hasRememberedVerificationSecrets()) {
      attachCurrentVerificationRedactor(page);
    }
    attachCurrentMailboxRedactor(page);
    const redactors = verificationRedactors.get(page);
    const pageMailboxRedactors = mailboxRedactors.get(page);
    const hasActiveSecrets =
      hasRememberedVerificationSecrets() || (redactors?.size ?? 0) > 0;
    const hasPrivateMailboxHistory =
      verificationHistoryIsPrivate() ||
      [...(pageMailboxRedactors ?? [])].some((r) => r.hasHistory());
    const shouldCheckChildFrameText =
      hasActiveSecrets || hasPrivateMailboxHistory;
    const redact = (value: string) => {
      for (const redactKnown of redactors ?? []) value = redactKnown(value);
      value = redactVerificationText(value);
      for (const mailboxRedactor of pageMailboxRedactors ?? []) {
        if (mailboxRedactor.hasHistory()) value = mailboxRedactor.redact(value);
      }
      return redactObservedMailboxText(value);
    };
    const readChildFrameTexts = async (): Promise<{
      texts: string[];
      unreadable: boolean;
    }> => {
      if (!shouldCheckChildFrameText || typeof page.frames !== "function") {
        return { texts: [], unreadable: false };
      }
      const mainFrame =
        typeof page.mainFrame === "function" ? page.mainFrame() : null;
      const texts: string[] = [];
      let unreadable = false;
      for (const frame of page.frames()) {
        if (frame === mainFrame) continue;
        if (typeof frame.isDetached === "function" && frame.isDetached()) {
          continue;
        }
        if (typeof frame.locator !== "function") {
          unreadable = true;
          continue;
        }
        try {
          const body = frame.locator("body");
          if (typeof body.count === "function" && (await body.count()) === 0) {
            continue;
          }
          const frameText = await readVisibleText(body);
          if (frameText) texts.push(frameText);
        } catch (error) {
          if (isDetachedFrameError(frame, error)) continue;
          // Fail closed: an attached child frame we could not inspect may contain
          // an echoed secret or mailbox excerpt, so omit the screenshot.
          unreadable = true;
        }
      }
      return { texts, unreadable };
    };
    const omitImageForAction =
      (activeSecretWrites.get(page) ?? 0) > 0 ||
      (hasActiveSecrets &&
        (SECRET_WRITE_ACTIONS.has(action) || bytes !== undefined));
    const hasRememberedSecretInVisibleInput = async (): Promise<boolean> => {
      if (!hasActiveSecrets) {
        return false;
      }
      for (const frame of page.frames()) {
        if (typeof frame.isDetached === "function" && frame.isDetached()) {
          continue;
        }
        if (typeof frame.evaluate !== "function") continue;
        const values = await frame
          .evaluate(() => {
            const out: string[] = [];
            const collect = (root: Document | ShadowRoot) => {
              for (const el of root.querySelectorAll(
                "input:not([type='hidden']), textarea",
              )) {
                if (
                  (el instanceof HTMLInputElement ||
                    el instanceof HTMLTextAreaElement) &&
                  el.value &&
                  el.getClientRects().length > 0 &&
                  getComputedStyle(el).visibility !== "hidden"
                ) {
                  out.push(el.value);
                }
              }
              for (const el of root.querySelectorAll("*")) {
                if (el.shadowRoot) collect(el.shadowRoot);
              }
            };
            collect(document);
            return out;
          })
          .catch(() => [] as string[]);
        if (values.some((value) => redact(value) !== value)) return true;
      }
      return false;
    };
    const startTransientCaptureWatch = async (): Promise<
      () => Promise<boolean>
    > => {
      if (!hasActiveSecrets) return () => Promise.resolve(false);
      const token = `__nestorTransientWatch_${started}_${Math.random().toString(36).slice(2)}`;
      const watchedFrames: Frame[] = [];
      for (const frame of page.frames()) {
        if (
          (typeof frame.isDetached === "function" && frame.isDetached()) ||
          typeof frame.evaluate !== "function"
        ) {
          continue;
        }
        const installed = await frame
          .evaluate((watchKey) => {
            const host = window as unknown as Record<string, unknown>;
            const observed: string[] = [];
            const push = (text: string | null | undefined) => {
              if (!text || observed.length >= 200) return;
              const trimmed = text.trim();
              if (trimmed) observed.push(trimmed);
            };
            const recordRecord = (record: MutationRecord) => {
              if (record.type === "characterData") {
                push(record.oldValue);
                push(record.target.textContent);
              } else if (record.type === "attributes") {
                push(record.oldValue);
                if (record.target instanceof Element) {
                  push(record.target.getAttribute("value"));
                }
              } else {
                for (const node of record.addedNodes) push(node.textContent);
                for (const node of record.removedNodes) push(node.textContent);
              }
            };
            const observeOpts: MutationObserverInit = {
              childList: true,
              subtree: true,
              characterData: true,
              characterDataOldValue: true,
              attributes: true,
              attributeFilter: ["value"],
              attributeOldValue: true,
            };
            const observedRoots = new Set<Node>();
            const observeTree = (root: Document | Element | ShadowRoot) => {
              if (!observedRoots.has(root)) {
                observedRoots.add(root);
                observer.observe(root, observeOpts);
              }
              if (root instanceof Element && root.shadowRoot) {
                observeTree(root.shadowRoot);
              }
              if ("querySelectorAll" in root) {
                for (const el of root.querySelectorAll("*")) {
                  if (el.shadowRoot) observeTree(el.shadowRoot);
                }
              }
            };
            const observer = new MutationObserver((records) => {
              for (const record of records) {
                recordRecord(record);
                for (const node of record.addedNodes) {
                  if (node instanceof Element) observeTree(node);
                }
              }
            });
            if (document.documentElement) {
              observeTree(document.documentElement);
            }
            const onFieldEvent = (event: Event) => {
              const target = event.target;
              if (
                target instanceof HTMLInputElement ||
                target instanceof HTMLTextAreaElement
              ) {
                push(target.value);
              }
            };
            document.addEventListener("input", onFieldEvent, true);
            document.addEventListener("change", onFieldEvent, true);
            host[watchKey] = () => {
              for (const record of observer.takeRecords()) recordRecord(record);
              observer.disconnect();
              document.removeEventListener("input", onFieldEvent, true);
              document.removeEventListener("change", onFieldEvent, true);
              delete host[watchKey];
              return observed;
            };
            return true;
          }, token)
          .catch(() => false);
        if (installed) watchedFrames.push(frame);
      }
      return async () => {
        let sawTransientSecret = false;
        for (const frame of watchedFrames) {
          if (typeof frame.isDetached === "function" && frame.isDetached()) {
            continue;
          }
          const observed = await frame
            .evaluate((watchKey) => {
              const host = window as unknown as Record<
                string,
                (() => string[]) | undefined
              >;
              const stop = host[watchKey];
              return typeof stop === "function" ? stop() : ([] as string[]);
            }, token)
            .catch(() => [] as string[]);
          if (observed.some((value) => redact(value) !== value)) {
            sawTransientSecret = true;
          }
        }
        return sawTransientSecret;
      };
    };
    // Secrets remain masked in all frames. Text collection never reads input values.
    const capture = await withBrowserReadLiveness(page, async () => {
      if (
        pageTraceIsPrivate(page) ||
        (await verificationInputMasks(page)).length
      )
        return null;
      const beforeSecretInInput = await hasRememberedSecretInVisibleInput();
      const beforeText = shouldCheckChildFrameText
        ? await readVisibleText(page.locator("body"))
        : "";
      const beforeChild = await readChildFrameTexts();
      const beforeTextHasSecret =
        beforeChild.unreadable ||
        (beforeText !== "" && redact(beforeText) !== beforeText) ||
        beforeChild.texts.some((frameText) => redact(frameText) !== frameText);
      const masks = await secretFieldMasks(page);
      const skipImage =
        omitImageForAction || beforeSecretInInput || beforeTextHasSecret;
      const stopTransientWatch = skipImage
        ? () => Promise.resolve(false)
        : await startTransientCaptureWatch();
      let image: Uint8Array | null = null;
      let transientSecretObserved = false;
      try {
        image = skipImage
          ? null
          : bytes && !masks.sensitive
            ? bytes
            : await captureMaskedPageImage(page, masks);
      } finally {
        transientSecretObserved = await stopTransientWatch();
      }
      const text = await readVisibleText(page.locator("body"));
      const afterChild = await readChildFrameTexts();
      if ((await verificationInputMasks(page)).length) return null;
      const afterSecretInInput =
        beforeSecretInInput || (await hasRememberedSecretInVisibleInput());
      return {
        text,
        image,
        beforeText,
        beforeChildTexts: beforeChild.texts,
        afterChildTexts: afterChild.texts,
        unreadableChildFrame: beforeChild.unreadable || afterChild.unreadable,
        secretInVisibleInput: afterSecretInInput,
        transientSecretObserved,
      };
    });
    if (pageTraceIsPrivate(page) || !capture) return omitSnapshot();
    const {
      text,
      image,
      beforeText,
      beforeChildTexts,
      afterChildTexts,
      unreadableChildFrame,
      secretInVisibleInput,
      transientSecretObserved,
    } = capture;
    const visibleText = redact(text);
    const childFrameTextHasSecret =
      unreadableChildFrame ||
      [...beforeChildTexts, ...afterChildTexts].some(
        (frameText) => redact(frameText) !== frameText,
      );
    // Text can be redacted by value, but an image of an echoed/typed code cannot.
    const shot =
      image &&
      !omitImageForAction &&
      !secretInVisibleInput &&
      !transientSecretObserved &&
      !childFrameTextHasSecret &&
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
  attachCurrentMailboxRedactor(page);
  return new Proxy(hands, {
    get(target, key, receiver) {
      const method: unknown = Reflect.get(target, key, receiver);
      if (typeof method !== "function") return method;
      return (...args: unknown[]) => {
        attachCurrentMailboxRedactor(page);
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
        const actionName = String(key);
        const isSecretWrite =
          SECRET_WRITE_ACTIONS.has(actionName) &&
          (hasRememberedVerificationSecrets() ||
            args.some(
              (arg) =>
                typeof arg === "string" && wasObservedInPrivateMailbox(arg),
            ));
        if (isSecretWrite) {
          activeSecretWrites.set(page, (activeSecretWrites.get(page) ?? 0) + 1);
        }
        const releaseSecretWrite = () => {
          if (!isSecretWrite) return;
          const remaining = (activeSecretWrites.get(page) ?? 1) - 1;
          if (remaining > 0) activeSecretWrites.set(page, remaining);
          else activeSecretWrites.delete(page);
        };
        try {
          const value: unknown = Reflect.apply(method, target, args);
          if (
            value &&
            typeof value === "object" &&
            "then" in value &&
            typeof value.then === "function"
          )
            return Promise.resolve(value).finally(() => {
              releaseSecretWrite();
              void tracePage(page, actionName);
            });
          releaseSecretWrite();
          void tracePage(page, actionName);
          return value;
        } catch (error) {
          releaseSecretWrite();
          void tracePage(page, actionName);
          throw error;
        }
      };
    },
  });
}
