interface NestedFile {
  name: string;
  size: number;
  field: string | null;
  nodeRef: string | null;
}

/** Runs in the page: the one file input this control stands for. */
export function findAssociatedFileInput(element: Element): Element | null {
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
}

/** Runs in the page: the part of the control a person would drop on. */
export function findDropPoint(element: Element): Element {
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
}

/** Runs in the page: the files held by the inputs inside this control. */
export function readNestedFiles([element]: (HTMLElement | SVGElement)[]): {
  files: NestedFile[];
} {
  if (!element) return { files: [] };
  const deepInputs: HTMLInputElement[] = [];
  const seen = new WeakSet<Node>();
  const walk = (scope: Element | ShadowRoot) => {
    if (seen.has(scope)) return;
    seen.add(scope);
    for (const el of Array.from(scope.querySelectorAll('input[type="file"]'))) {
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
}

/** Runs in the page: what kind of control this is, so that no form is sent or cleared by an attachment. */
export function describeUploadTrigger(element: Element) {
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
}
