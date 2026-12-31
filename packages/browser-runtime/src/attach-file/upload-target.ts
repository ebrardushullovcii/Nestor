import type { Locator } from "playwright";
import type { AttachFileOutcome } from "./input-state";

export interface UploadTargetSnapshot {
  boxText: string | null;
  documentFileMentions: number;
}

/** Runs in the page: what the field shows about its files. */
function readUploadTarget(
  [element]: (HTMLElement | SVGElement)[],
  expectedName: string,
) {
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
    .evaluateAll(readUploadTarget, fileName)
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
