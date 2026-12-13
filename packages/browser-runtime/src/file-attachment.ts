import { withNavigationLiveness } from "./browser-navigation";
import { selectNativeFile } from "./native-file-selection";
import type { ApplyUploadFile } from "@nestor/contracts";
import type { ElementHandle, FileChooser, Locator, Page } from "playwright";

export interface AttachFileOutcome {
  methodUsed: "input" | "chooser" | "drop";
  /** True when a synthetic drop event's default action was prevented by a page handler. */
  dropDefaultPrevented?: boolean;
  /** True when the file input held the chosen file immediately after dispatch. */
  heldInInput?: boolean;
  /** True when dispatching the gesture changed the target input's FileList to hold the file. */
  fileStateChanged?: boolean;
  /** True when the target element disconnected from the DOM during attachment. */
  targetDisconnected?: boolean;
  /** Name or id of the file input that actually received the file, when known. */
  boundInputField?: string | null;
  /** Stamped `data-nestor-control-ref` of the connected file input that received the file. */
  boundInputNodeRef?: string | null;
}

const CHOOSER_EVENT_WAIT_MS = 2_000;

type InputFileSnapshot = readonly { name: string; size: number }[];

async function resolveFirstElementHandle(
  locator: Locator,
): Promise<ElementHandle<Element> | null> {
  const handles = await locator.elementHandles().catch(() => []);
  const [first, ...rest] = handles;
  for (const extra of rest) {
    await extra.dispose().catch(() => undefined);
  }
  return (first as ElementHandle<Element> | undefined) ?? null;
}

async function readPostInputState(
  input: Locator | ElementHandle<Node>,
  fileName: string,
): Promise<{
  heldInInput: boolean;
  targetDisconnected: boolean;
  boundInputField: string | null;
  boundInputNodeRef: string | null;
  files: InputFileSnapshot;
}> {
  const inspect = (
    node: Node,
    expectedName: string,
  ): {
    heldInInput: boolean;
    targetDisconnected: boolean;
    boundInputField: string | null;
    boundInputNodeRef: string | null;
    files: { name: string; size: number }[];
  } => {
    const disconnected = !node.isConnected;
    if (!(node instanceof HTMLInputElement) || node.type !== "file") {
      return {
        heldInInput: false,
        targetDisconnected: disconnected,
        boundInputField: null,
        boundInputNodeRef: null,
        files: [],
      };
    }
    const files = Array.from(node.files ?? []).map((entry) => ({
      name: entry.name,
      size: entry.size,
    }));
    const held = files.some(
      (entry) => entry.name.toLowerCase() === expectedName.toLowerCase(),
    );
    return {
      heldInInput: held,
      targetDisconnected: disconnected,
      boundInputField: node.name || node.id || null,
      boundInputNodeRef: node.getAttribute("data-nestor-control-ref"),
      files,
    };
  };
  try {
    if ("evaluateAll" in input) {
      return await input.evaluateAll(([node], expectedName) => {
        if (!node || !node.isConnected) {
          return {
            heldInInput: false,
            targetDisconnected: true,
            boundInputField: null,
            boundInputNodeRef: null,
            files: [],
          };
        }
        if (!(node instanceof HTMLInputElement) || node.type !== "file") {
          return {
            heldInInput: false,
            targetDisconnected: false,
            boundInputField: null,
            boundInputNodeRef: null,
            files: [],
          };
        }
        const files = Array.from(node.files ?? []).map((entry) => ({
          name: entry.name,
          size: entry.size,
        }));
        const held = files.some(
          (entry) => entry.name.toLowerCase() === expectedName.toLowerCase(),
        );
        return {
          heldInInput: held,
          targetDisconnected: false,
          boundInputField: node.name || node.id || null,
          boundInputNodeRef: node.getAttribute("data-nestor-control-ref"),
          files,
        };
      }, fileName);
    }
    return await input.evaluate(inspect, fileName);
  } catch {
    return {
      heldInInput: false,
      targetDisconnected: true,
      boundInputField: null,
      boundInputNodeRef: null,
      files: [],
    };
  }
}

function fileListChangedToHold(
  before: InputFileSnapshot,
  after: InputFileSnapshot,
  file: ApplyUploadFile,
): boolean {
  const lowerName = file.name.toLowerCase();
  const afterHas = after.some(
    (entry) => entry.name.toLowerCase() === lowerName,
  );
  if (!afterHas) return false;
  const beforeSameExact = before.filter(
    (entry) =>
      entry.name.toLowerCase() === lowerName &&
      entry.size === file.bytes.byteLength,
  ).length;
  const afterSameExact = after.filter(
    (entry) =>
      entry.name.toLowerCase() === lowerName &&
      entry.size === file.bytes.byteLength,
  ).length;
  if (afterSameExact !== beforeSameExact) return true;
  if (before.length !== after.length) return true;
  return before.some(
    (entry, index) =>
      after[index]?.name.toLowerCase() !== entry.name.toLowerCase() ||
      after[index]?.size !== entry.size,
  );
}

async function dispatchSyntheticDrop(
  zone: ElementHandle<Element>,
  file: ApplyUploadFile,
): Promise<{ dropDefaultPrevented: boolean; targetDisconnected: boolean }> {
  return zone.evaluate(
    (node, data) => {
      const transfer = new DataTransfer();
      transfer.items.add(
        new File([new Uint8Array(data.bytes)], data.name, {
          type: data.mimeType,
        }),
      );
      let dropDefaultPrevented = false;
      for (const type of ["dragenter", "dragover", "drop"]) {
        const event = new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        });
        const notPrevented = node.dispatchEvent(event);
        if (type === "drop") {
          dropDefaultPrevented = !notPrevented || event.defaultPrevented;
        }
      }
      return {
        dropDefaultPrevented,
        targetDisconnected: !node.isConnected,
      };
    },
    {
      name: file.name,
      mimeType: file.mimeType,
      bytes: Array.from(file.bytes),
    },
  );
}

type ChooserOwnership =
  | { kind: "nativeInput"; input: Locator }
  | { kind: "customTrigger"; trigger: Locator }
  | { kind: "closedShadow" };

async function waitForFileChooserOnTrigger(
  page: Page,
  triggerClick: () => Promise<void>,
  file: ApplyUploadFile,
  ownership: ChooserOwnership,
): Promise<AttachFileOutcome> {
  // Snapshot pre-existing connected file inputs before clicking so dynamically
  // created programmatic inputs stay allowed while pre-existing sibling inputs
  // (for example a Cover Letter input opened by a Resume trigger) are rejected.
  const targetLocator =
    ownership.kind === "nativeInput"
      ? ownership.input
      : ownership.kind === "customTrigger"
        ? ownership.trigger
        : null;
  const targetHandle = targetLocator
    ? await resolveFirstElementHandle(targetLocator)
    : null;
  const targetFrame = targetHandle
    ? await targetHandle.ownerFrame().catch(() => null)
    : targetLocator
      ? null
      : page.mainFrame();
  // Snapshot pre-existing connected file inputs in `targetFrame`'s main world so
  // `targetFrame.evaluate` can safely receive `preExistingHandle` alongside
  // `chooserElement` and `targetHandle` in the same execution context.
  const preExistingHandle = targetFrame
    ? await targetFrame
        .evaluateHandle(() => {
          const out: Element[] = [];
          const seen = new WeakSet<Node>();
          const walk = (scope: Document | Element | ShadowRoot) => {
            if (seen.has(scope)) return;
            seen.add(scope);
            for (const el of Array.from(
              scope.querySelectorAll('input[type="file"]'),
            )) {
              out.push(el);
            }
            for (const el of Array.from(scope.querySelectorAll("*"))) {
              if (el.shadowRoot) walk(el.shadowRoot);
            }
          };
          walk(document);
          return out;
        })
        .catch(() => null)
    : null;

  // Register before clicking and detach even when the page goes silent.
  let receive!: (chooser: FileChooser) => void;
  const choosing = new Promise<FileChooser>((resolve) => {
    receive = resolve;
  });
  page.on("filechooser", receive);
  try {
    let outcome: AttachFileOutcome = { methodUsed: "chooser" };
    await withNavigationLiveness(page, async () => {
      await triggerClick();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const chooser = await Promise.race([
        choosing,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), CHOOSER_EVENT_WAIT_MS);
        }),
      ]).finally(() => {
        if (timer !== undefined) clearTimeout(timer);
      });
      if (!chooser) {
        throw new Error("Clicking this control did not open a file chooser.");
      }
      const chooserElement = chooser.element();
      const disconnectedChooser = await chooserElement
        .evaluate((node) => !node.isConnected)
        .catch(() => false);
      let owned = disconnectedChooser;
      if (!owned) {
        const chooserFrame = await chooserElement
          .ownerFrame()
          .catch(() => null);
        const sameFrame =
          targetFrame !== null &&
          chooserFrame !== null &&
          chooserFrame === targetFrame;
        if (sameFrame && targetFrame) {
          owned = await targetFrame
            .evaluate(
              ({ chooser: node, mode, target, preExisting }) => {
                if (!node.isConnected) return true;
                const existing = preExisting ?? [];
                // Dynamically created input (even if appended temporarily to body)
                // or an input inside a closed shadow root was not in the open-DOM snapshot.
                if (!existing.includes(node as Element)) return true;
                if (mode === "closedShadow") return false;
                if (!target) return false;
                if (mode === "nativeInput") {
                  return node === target;
                }
                const parentOf = (el: Element): Element | null =>
                  el.parentElement ??
                  (el.getRootNode() instanceof ShadowRoot
                    ? (el.getRootNode() as ShadowRoot).host
                    : null);
                const deepQueryAll = (
                  root: Element | Document | ShadowRoot,
                  selector: string,
                ): Element[] => {
                  const out: Element[] = [];
                  const seen = new WeakSet<Node>();
                  const walk = (scope: Element | Document | ShadowRoot) => {
                    if (seen.has(scope)) return;
                    seen.add(scope);
                    for (const el of Array.from(
                      scope.querySelectorAll(selector),
                    )) {
                      out.push(el);
                    }
                    for (const el of Array.from(scope.querySelectorAll("*"))) {
                      if (el.shadowRoot) walk(el.shadowRoot);
                    }
                  };
                  if (root instanceof Element && root.shadowRoot) {
                    walk(root.shadowRoot);
                  }
                  walk(root);
                  return out;
                };
                if (
                  target instanceof HTMLLabelElement &&
                  target.control === node
                ) {
                  return true;
                }
                // A flat form can put a custom trigger and its hidden input
                // directly beside each other, without a field wrapper.
                if (
                  target.nextElementSibling === node ||
                  target.previousElementSibling === node
                )
                  return true;
                const root = target.getRootNode();
                if (
                  node instanceof Element &&
                  node.id &&
                  (root instanceof Document || root instanceof ShadowRoot)
                ) {
                  for (const attr of ["aria-controls", "aria-owns"]) {
                    const ids = (target.getAttribute(attr) ?? "")
                      .split(/\s+/u)
                      .filter(Boolean);
                    if (ids.includes(node.id)) return true;
                  }
                }
                if (
                  target instanceof Element &&
                  deepQueryAll(target, 'input[type="file"]').includes(
                    node as Element,
                  )
                ) {
                  return true;
                }
                if (target instanceof Element) {
                  for (
                    let box = parentOf(target), depth = 0;
                    box && depth < 8;
                    box = parentOf(box), depth += 1
                  ) {
                    if (box.matches("form, body, main")) break;
                    const fields = deepQueryAll(
                      box,
                      "input, select, textarea",
                    ).filter(
                      (field) =>
                        !(
                          field instanceof HTMLInputElement &&
                          field.type === "hidden"
                        ),
                    );
                    const fileInputs = fields.filter(
                      (field) =>
                        field instanceof HTMLInputElement &&
                        field.type === "file",
                    );
                    if (
                      fields.length > fileInputs.length ||
                      fileInputs.length > 1
                    ) {
                      break;
                    }
                    if (fileInputs.length === 1 && fileInputs[0] === node) {
                      return true;
                    }
                  }
                }
                return false;
              },
              {
                chooser: chooserElement,
                mode: ownership.kind,
                target: targetHandle,
                preExisting: preExistingHandle,
              },
            )
            .catch(() => false);
        }
      }
      if (!owned) {
        throw new Error(
          ownership.kind === "nativeInput"
            ? "The field did not open its own file chooser."
            : "This control opened a file chooser for a different field.",
        );
      }
      await selectNativeFile(page, chooser, file);
      const state = await readPostInputState(chooserElement, file.name);
      outcome = {
        methodUsed: "chooser",
        heldInInput: state.heldInInput,
        fileStateChanged: state.heldInInput,
        targetDisconnected: state.targetDisconnected,
        boundInputField: state.boundInputField,
        boundInputNodeRef: state.boundInputNodeRef,
      };
    });
    return outcome;
  } finally {
    page.off("filechooser", receive);
    await targetHandle?.dispose().catch(() => undefined);
    await preExistingHandle?.dispose().catch(() => undefined);
  }
}

export interface UploadTargetSnapshot {
  boxText: string | null;
  documentFileMentions: number;
}

/**
 * Snapshot visible text in the target's exclusive field box (crossing open
 * shadow roots) and document-level filename mentions so callers can tell
 * whether a synthetic drop changed the attachment UI.
 */
export async function readUploadTargetSnapshot(
  locator: Locator,
  fileName: string,
): Promise<UploadTargetSnapshot> {
  // Single non-waiting query: async upload handlers (e.g. presign -> input.remove())
  // can detach the input right after file selection, where count() + evaluate()
  // would race and stall on Playwright's default locator auto-wait.
  return locator
    .evaluateAll(([element], expectedName) => {
      if (!element) {
        return { boxText: null, documentFileMentions: 0 };
      }
      const parentOf = (node: Element): Element | null =>
        node.parentElement ??
        (node.getRootNode() instanceof ShadowRoot
          ? (node.getRootNode() as ShadowRoot).host
          : null);
      const deepQueryAll = (
        root: Element | Document | ShadowRoot,
        selector: string,
      ): Element[] => {
        const out: Element[] = [];
        const seen = new WeakSet<Node>();
        const walk = (scope: Element | Document | ShadowRoot) => {
          if (seen.has(scope)) return;
          seen.add(scope);
          for (const el of Array.from(scope.querySelectorAll(selector))) {
            out.push(el);
          }
          for (const el of Array.from(scope.querySelectorAll("*"))) {
            if (el.shadowRoot) walk(el.shadowRoot);
          }
        };
        if (root instanceof Element && root.shadowRoot) walk(root.shadowRoot);
        walk(root);
        return out;
      };
      const ownInputs = new Set(
        element instanceof HTMLInputElement && element.type === "file"
          ? [element]
          : deepQueryAll(element, 'input[type="file"]'),
      );
      let box: Element = element;
      for (
        let node = parentOf(element), depth = 0;
        node && depth < 8;
        node = parentOf(node), depth += 1
      ) {
        if (node.matches("form, body, main")) break;
        const other = deepQueryAll(node, "input, select, textarea").some(
          (field) =>
            !ownInputs.has(field) &&
            !(field instanceof HTMLInputElement && field.type === "hidden"),
        );
        if (other) break;
        box = node;
      }
      const collectText = (node: Element | ShadowRoot): string => {
        let text = "";
        for (const child of Array.from(node.childNodes)) {
          if (child.nodeType === 3) {
            text += child.textContent ?? "";
          } else if (child instanceof Element) {
            const style = getComputedStyle(child);
            if (
              style.display === "none" ||
              style.visibility === "hidden" ||
              child.matches("[hidden], [aria-hidden='true']")
            ) {
              continue;
            }
            text += " " + collectText(child.shadowRoot ?? child);
          }
        }
        return text;
      };
      const boxText = collectText(
        box instanceof Element && box.shadowRoot ? box.shadowRoot : box,
      )
        .replace(/\s+/gu, " ")
        .trim();
      const docText = element.ownerDocument?.body
        ? collectText(element.ownerDocument.body).toLowerCase()
        : "";
      const lower = expectedName.trim().toLowerCase();
      let documentFileMentions = 0;
      if (lower && docText) {
        let idx = 0;
        while ((idx = docText.indexOf(lower, idx)) !== -1) {
          documentFileMentions += 1;
          idx += lower.length;
        }
        if (documentFileMentions === 0) {
          const dot = lower.lastIndexOf(".");
          const stem = dot >= 6 ? lower.slice(0, dot) : "";
          const ext = dot > 0 ? lower.slice(dot + 1) : "";
          if (stem.length >= 8 && ext) {
            for (const match of docText.matchAll(
              /([^\s"'()[\]{}<>]{6,})(?:\.{2,}|…)([^\s"'()[\]{}<>]*)/gu,
            )) {
              const prefix = (match[1] ?? "").replace(/\.+$/u, "");
              const suffix = match[2] ?? "";
              if (
                prefix.length >= 6 &&
                stem.startsWith(prefix) &&
                suffix.endsWith(ext) &&
                lower.endsWith(suffix) &&
                prefix.length + suffix.length < lower.length
              ) {
                documentFileMentions += 1;
              }
            }
          }
        }
      }
      return { boxText, documentFileMentions };
    }, fileName)
    .catch(() => ({ boxText: null, documentFileMentions: 0 }));
}

/**
 * Confirm whether a synthetic drop produced observable evidence (input FileList
 * change, DOM unmount, attachment UI / filename change, or a file-correlated
 * upload request). Ignores `preventDefault()` alone and unrelated requests.
 */
export async function confirmSyntheticDropEffect(input: {
  locator: Locator;
  fileName: string;
  outcome: AttachFileOutcome;
  before: UploadTargetSnapshot;
  hasCorrelatedRequest: () => boolean;
}): Promise<boolean> {
  const { locator, fileName, outcome, before, hasCorrelatedRequest } = input;
  if (outcome.methodUsed !== "drop") return true;
  if (outcome.fileStateChanged || outcome.targetDisconnected) return true;
  if (hasCorrelatedRequest()) return true;
  const after = await readUploadTargetSnapshot(locator, fileName);
  if (after.boxText === null) return true;
  if (after.boxText !== before.boxText) return true;
  if (after.documentFileMentions > before.documentFileMentions) return true;
  return false;
}

/** Attach a file through a closed-shadow clickable trigger via its file chooser. */
export async function attachFileViaClosedShadowTrigger(
  page: Page,
  triggerClick: () => Promise<{ ok: boolean; error?: string }>,
  file: ApplyUploadFile,
): Promise<AttachFileOutcome> {
  return waitForFileChooserOnTrigger(
    page,
    async () => {
      const clicked = await triggerClick();
      if (!clicked.ok) {
        throw new Error(clicked.error || "The control could not be clicked.");
      }
    },
    file,
    { kind: "closedShadow" },
  );
}

/** One attachment gesture. The caller owns ordering, retries and authorization. */
export async function attachFile(
  page: Page,
  input: Locator,
  file: ApplyUploadFile,
): Promise<AttachFileOutcome> {
  const payload = {
    name: file.name,
    mimeType: file.mimeType,
    buffer: Buffer.from(file.bytes),
  };
  const inputHandle = await resolveFirstElementHandle(input);
  if (!inputHandle) {
    throw new Error("Stale control; observe again.");
  }
  try {
    const isNativeFileInput = await inputHandle
      .evaluate(
        (element) =>
          element instanceof HTMLInputElement && element.type === "file",
      )
      .catch(() => false);

    if (isNativeFileInput) {
      if (!file.method || file.method === "input") {
        // HTML accept is a picker hint, already exposed in the page read.
        // Use the exact selected document and read the site's own validation.
        await inputHandle.setInputFiles(payload, { timeout: 0 });
        const state = await readPostInputState(inputHandle, file.name);
        return {
          methodUsed: "input",
          heldInInput: state.heldInInput,
          fileStateChanged: state.heldInInput,
          targetDisconnected: state.targetDisconnected,
          boundInputField: state.boundInputField,
          boundInputNodeRef: state.boundInputNodeRef,
        };
      }
      // Bind to this input's own field, including a frame or open shadow root.
      // Never wander into another field or use a form's submit button as a chooser.
      const target = await inputHandle.evaluateHandle((element, method) => {
      const parentOf = (node: Element): Element | null =>
        node.parentElement ??
        (node.getRootNode() instanceof ShadowRoot
          ? (node.getRootNode() as ShadowRoot).host
          : null);
      const deepQueryAll = (
        root: Element | Document | ShadowRoot,
        selector: string,
      ): Element[] => {
        const out: Element[] = [];
        const seen = new WeakSet<Node>();
        const walk = (scope: Element | Document | ShadowRoot) => {
          if (seen.has(scope)) return;
          seen.add(scope);
          for (const el of Array.from(scope.querySelectorAll(selector))) {
            out.push(el);
          }
          for (const el of Array.from(scope.querySelectorAll("*"))) {
            if (el.shadowRoot) walk(el.shadowRoot);
          }
        };
        if (root instanceof Element && root.shadowRoot) walk(root.shadowRoot);
        walk(root);
        return out;
      };
      const visible = (node: Element) =>
        node.getClientRects().length > 0 &&
        getComputedStyle(node).visibility !== "hidden";
      const uploadTerms =
        /\b(?:choose|select|browse|attach|upload|drop|file|resume|cv|datei|hochladen|fichier|télécharger|importer|archivo|subir|adjuntar|arquivo|carregar|anexar|carica|allega|bestand|plik|prześlij)\b/iu;
      const isForbiddenButton = (candidate: Element) =>
        /\b(?:remove|delete|clear|cancel)\b|^[\s×✕✖x]*$/iu.test(
          `${candidate.getAttribute("aria-label") ?? ""} ${candidate instanceof HTMLInputElement ? candidate.value : ""} ${candidate.textContent ?? ""}`,
        ) ||
        (candidate instanceof HTMLInputElement &&
          (candidate.type === "submit" ||
            candidate.type === "image" ||
            candidate.type === "reset")) ||
        (candidate instanceof HTMLButtonElement &&
          !candidate.hasAttribute("type") &&
          !candidate.form &&
          !uploadTerms.test(
            `${candidate.getAttribute("aria-label") ?? ""} ${candidate.getAttribute("title") ?? ""} ${candidate.textContent ?? ""}`,
          )) ||
        (candidate instanceof HTMLButtonElement &&
          (candidate.type === "reset" ||
            candidate.getAttribute("type")?.toLowerCase() === "submit" ||
            (candidate.type === "submit" && Boolean(candidate.form)) ||
            candidate.hasAttribute("formaction")));

      const root = element.getRootNode() as Document | ShadowRoot;
      let box: Element | null = null;
      for (
        let node = parentOf(element), depth = 0;
        node && depth < 8;
        node = parentOf(node), depth += 1
      ) {
        if (
          node.matches("form, body, main") ||
          deepQueryAll(node, "input,select,textarea").some(
            (other) =>
              other !== element &&
              !(other instanceof HTMLInputElement && other.type === "hidden"),
          )
        )
          break;
        box = node;
        if (method === "chooser") {
          if (
            node instanceof HTMLLabelElement &&
            node.control === element &&
            visible(node)
          )
            return node;
          const button = deepQueryAll(node, 'button, [role="button"], label')
            .sort(
              (left, right) =>
                Number(left instanceof HTMLLabelElement) -
                Number(right instanceof HTMLLabelElement),
            )
            .find(
              (candidate) =>
                visible(candidate) &&
                !isForbiddenButton(candidate) &&
                (!(candidate instanceof HTMLLabelElement) ||
                  candidate.control === element),
            );
          if (button) return button;
          if (
            visible(node) &&
            node.matches('button, [role="button"]') &&
            !isForbiddenButton(node)
          )
            return node;
        } else if (
          visible(node) &&
          (node.hasAttribute("ondrop") ||
            node.matches(
              '[role="button"], [data-drop], [data-dropzone], [aria-dropeffect], [class*="dropzone" i]',
            ))
        )
          return node;
      }
      if (method === "chooser" && element.id) {
        const ownLabel = Array.from(root.querySelectorAll("label")).find(
          (node) => node.htmlFor === element.id && visible(node),
        );
        if (ownLabel) return ownLabel;
        if (root instanceof ShadowRoot && element.ownerDocument) {
          const hostLabel = Array.from(
            element.ownerDocument.querySelectorAll("label"),
          ).find((node) => node.htmlFor === element.id && visible(node));
          if (hostLabel) return hostLabel;
        }
      }
      // The native control can open its own chooser without a separate
      // label or button, including when CSS hides it.
      if (method === "chooser") return element;
      if (method !== "drop" || !box) return null;
      // Drop where a person would: on whatever shows at the middle of the
      // field's box, so the event bubbles through the zone's own listener
      // wherever in the box it is attached. Else the input's nearest shown
      // ancestor.
      box.scrollIntoView({ block: "center" });
      const rect = box.getBoundingClientRect();
      const boxRoot = box.getRootNode() as Document | ShadowRoot;
      const hit =
        typeof boxRoot.elementFromPoint === "function"
          ? boxRoot.elementFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
            )
          : null;
      if (hit && box.contains(hit)) return hit;
      for (
        let node = parentOf(element);
        node && node !== parentOf(box);
        node = parentOf(node)
      )
        if (visible(node)) return node;
      return box;
    }, file.method);
    try {
      const element: ElementHandle<Element> | null = target.asElement();
      if (!element)
        throw new Error("This field has no reachable attachment target.");
      if (file.method === "chooser") {
        return await waitForFileChooserOnTrigger(
          page,
          async () => {
            const openedNative = await element.evaluate((node) => {
              if (!(node instanceof HTMLInputElement) || node.type !== "file")
                return false;
              node.click();
              return true;
            });
            if (!openedNative) await element.click({ timeout: 0, force: true });
          },
          file,
          { kind: "nativeInput", input },
        );
      }
      const beforeState = await readPostInputState(input, file.name);
      const dropped = await dispatchSyntheticDrop(element, file);
      const state = await readPostInputState(input, file.name);
      return {
        methodUsed: "drop",
        dropDefaultPrevented: dropped.dropDefaultPrevented,
        heldInInput: state.heldInInput,
        fileStateChanged: fileListChangedToHold(
          beforeState.files,
          state.files,
          file,
        ),
        targetDisconnected:
          dropped.targetDisconnected || state.targetDisconnected,
        boundInputField: state.boundInputField ?? beforeState.boundInputField,
        boundInputNodeRef:
          state.boundInputNodeRef ?? beforeState.boundInputNodeRef,
      };
    } finally {
      await target.dispose();
    }
  }

  // Non-<input type="file"> target: custom dropzone container, button, label, or shadow host.
  const targetMeta = await inputHandle.evaluate((element) => {
    const rawLabel = [
      element.getAttribute("aria-label") ?? "",
      element.getAttribute("title") ?? "",
      element instanceof HTMLInputElement ? element.value : "",
      element.textContent ?? "",
    ]
      .join(" ")
      .replace(/\s+/gu, " ")
      .trim();
    const uploadTerms =
      /\b(?:choose|select|browse|attach|upload|drop|file|resume|cv|datei|hochladen|fichier|télécharger|importer|archivo|subir|adjuntar|arquivo|carregar|anexar|carica|allega|bestand|plik|prześlij)\b/iu;
    const isSubmitOrReset =
      (element instanceof HTMLInputElement &&
        (element.type === "submit" ||
          element.type === "image" ||
          element.type === "reset")) ||
      (element instanceof HTMLButtonElement &&
        (element.type === "reset" ||
          element.getAttribute("type")?.toLowerCase() === "submit" ||
          (element.type === "submit" && Boolean(element.form)) ||
          element.hasAttribute("formaction"))) ||
      /^\s*(?:submit|send|apply)(?:\s+(?:application|now|my\s+application|form))?\s*$/iu.test(
        rawLabel,
      ) ||
      (!uploadTerms.test(rawLabel) &&
        /\b(?:submit(?:\s+my)?(?:\s+application)?|send\s+application|apply\s+now|complete\s+application|finish\s+application)\b/iu.test(
          rawLabel,
        ));
    const isRemoval = /\b(?:remove|delete|clear|cancel)\b|^[\s×✕✖x]*$/iu.test(
      rawLabel,
    );
    return {
      connected: element.isConnected,
      isSubmitOrReset,
      isRemoval,
    };
  });
  if (!targetMeta.connected) {
    throw new Error("Stale control; observe again.");
  }
  if (targetMeta.isSubmitOrReset) {
    throw new Error(
      "This control submits or resets the form and cannot be used as an upload target.",
    );
  }

  if (file.method === "drop") {
    const readNestedFiles = async (): Promise<{
      files: {
        name: string;
        size: number;
        field: string | null;
        nodeRef: string | null;
      }[];
    }> =>
      input
        .evaluateAll(([element]) => {
          if (!element) return { files: [] };
          const deepInputs: HTMLInputElement[] = [];
          const seen = new WeakSet<Node>();
          const walk = (scope: Element | ShadowRoot) => {
            if (seen.has(scope)) return;
            seen.add(scope);
            for (const el of Array.from(
              scope.querySelectorAll('input[type="file"]'),
            )) {
              if (el instanceof HTMLInputElement) deepInputs.push(el);
            }
            for (const el of Array.from(scope.querySelectorAll("*"))) {
              if (el.shadowRoot) walk(el.shadowRoot);
            }
          };
          if (element.shadowRoot) walk(element.shadowRoot);
          walk(element);
          const files: {
            name: string;
            size: number;
            field: string | null;
            nodeRef: string | null;
          }[] = [];
          for (const node of deepInputs) {
            const field = node.name || node.id || null;
            const nodeRef = node.getAttribute("data-nestor-control-ref");
            for (const entry of Array.from(node.files ?? [])) {
              files.push({
                name: entry.name,
                size: entry.size,
                field,
                nodeRef,
              });
            }
          }
          return { files };
        })
        .catch(() => ({ files: [] }));
    const beforeNested = await readNestedFiles();
    const dropHandle = await inputHandle.evaluateHandle((element) => {
      element.scrollIntoView({ block: "center" });
      const rect = element.getBoundingClientRect();
      const root = element.getRootNode() as Document | ShadowRoot;
      const hit =
        rect.width > 0 &&
        rect.height > 0 &&
        typeof root.elementFromPoint === "function"
          ? root.elementFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
            )
          : null;
      return hit && element.contains(hit) ? hit : element;
    });
    try {
      const zone = dropHandle.asElement();
      if (!zone) {
        throw new Error("This field has no reachable attachment target.");
      }
      const dropped = await dispatchSyntheticDrop(zone, file);
      const afterNested = await readNestedFiles();
      const lowerName = file.name.toLowerCase();
      const matchingNested = afterNested.files.filter(
        (entry) => entry.name.toLowerCase() === lowerName,
      );
      const uniqueNodeRefs = new Set(
        matchingNested
          .map((entry) => entry.nodeRef)
          .filter((value): value is string => Boolean(value)),
      );
      const uniqueFields = new Set(
        matchingNested
          .map((entry) => entry.field)
          .filter((value): value is string => Boolean(value)),
      );
      return {
        methodUsed: "drop",
        dropDefaultPrevented: dropped.dropDefaultPrevented,
        heldInInput: matchingNested.length > 0,
        fileStateChanged: fileListChangedToHold(
          beforeNested.files,
          afterNested.files,
          file,
        ),
        targetDisconnected: dropped.targetDisconnected,
        ...(uniqueFields.size === 1
          ? { boundInputField: [...uniqueFields][0] }
          : {}),
        ...(uniqueNodeRefs.size === 1
          ? { boundInputNodeRef: [...uniqueNodeRefs][0] }
          : {}),
      };
    } finally {
      await dropHandle.dispose();
    }
  }

  if (targetMeta.isRemoval) {
    throw new Error("This control cannot be pressed as a file chooser.");
  }

  if (!file.method || file.method === "input") {
    // Look for a single unambiguous <input type="file"> owned by this trigger
    // (label.control, aria-controls/owns, descendant/shadow input, or exclusive
    // dropzone container) without crossing into a sibling field.
    const associated = await inputHandle.evaluateHandle((element) => {
      const parentOf = (node: Element): Element | null =>
        node.parentElement ??
        (node.getRootNode() instanceof ShadowRoot
          ? (node.getRootNode() as ShadowRoot).host
          : null);
      const deepQueryAll = (
        root: Element | Document | ShadowRoot,
        selector: string,
      ): Element[] => {
        const out: Element[] = [];
        const seen = new WeakSet<Node>();
        const walk = (scope: Element | Document | ShadowRoot) => {
          if (seen.has(scope)) return;
          seen.add(scope);
          for (const el of Array.from(scope.querySelectorAll(selector))) {
            out.push(el);
          }
          for (const el of Array.from(scope.querySelectorAll("*"))) {
            if (el.shadowRoot) walk(el.shadowRoot);
          }
        };
        if (root instanceof Element && root.shadowRoot) walk(root.shadowRoot);
        walk(root);
        return out;
      };
      if (
        element instanceof HTMLLabelElement &&
        element.control instanceof HTMLInputElement &&
        element.control.type === "file"
      ) {
        return element.control;
      }
      const root = element.getRootNode();
      if (root instanceof Document || root instanceof ShadowRoot) {
        for (const attr of ["aria-controls", "aria-owns"]) {
          const ids = (element.getAttribute(attr) ?? "")
            .split(/\s+/u)
            .filter(Boolean);
          const referenced = ids
            .map((id) => root.getElementById(id))
            .filter(
              (node): node is HTMLInputElement =>
                node instanceof HTMLInputElement && node.type === "file",
            );
          if (referenced.length === 1) return referenced[0]!;
        }
      }
      const nested = deepQueryAll(element, 'input[type="file"]');
      if (nested.length === 1) return nested[0]!;
      for (
        let node = parentOf(element), depth = 0;
        node && depth < 4;
        node = parentOf(node), depth += 1
      ) {
        if (node.matches("form, body, main")) break;
        const fields = deepQueryAll(node, "input, select, textarea").filter(
          (field) =>
            !(field instanceof HTMLInputElement && field.type === "hidden"),
        );
        const fileInputs = fields.filter(
          (field) => field instanceof HTMLInputElement && field.type === "file",
        );
        if (fields.length > fileInputs.length || fileInputs.length > 1) break;
        if (fileInputs.length === 1) return fileInputs[0]!;
      }
      return null;
    });
    try {
      const fileInput = associated.asElement();
      if (fileInput) {
        await fileInput.setInputFiles(payload, { timeout: 0 });
        const state = await readPostInputState(fileInput, file.name);
        return {
          methodUsed: "input",
          heldInInput: state.heldInInput,
          fileStateChanged: state.heldInInput,
          targetDisconnected: state.targetDisconnected,
          boundInputField: state.boundInputField,
          boundInputNodeRef: state.boundInputNodeRef,
        };
      }
    } finally {
      await associated.dispose();
    }
  }

    // Fallback for custom dropzone triggers that open a programmatic file chooser
    // (e.g. `document.createElement('input')` + `.click()`) or explicit `method: "chooser"`.
    return await waitForFileChooserOnTrigger(
      page,
      async () => {
        await inputHandle.click({ timeout: 0, force: true });
      },
      file,
      { kind: "customTrigger", trigger: input },
    );
  } finally {
    await inputHandle.dispose().catch(() => undefined);
  }
}
