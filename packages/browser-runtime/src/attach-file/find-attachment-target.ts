import type { ApplyUploadFile } from "@nestor/contracts";

/** Runs in the page: what to press or drop on for this file input, never another field or a submit button. */
export function findAttachmentTarget(
  element: Element,
  method: ApplyUploadFile["method"],
): Element | null {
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
}
