// Observes the person's own trusted press of a final application control in a held tab,
// matching packages/browser-runtime/src/person-submission-observer.ts. Runs in the
// extension's isolated world (invisible to page scripts) and reports synchronously in
// capture phase so fast full-page POST navigations never unload before the press is sent.

export interface PersonSendPress {
  readonly pressedAt: number
  readonly origin: string
}

export interface PersonSendObserverOptions {
  readonly isActive: () => boolean
  readonly onPressed: (press: PersonSendPress) => void
  readonly doc?: Document
}

const FINAL_LABEL =
  /^(?:submit(?: (?:my|the|your))?(?: (?:job )?application)?|send(?: (?:my|the|your))?(?: (?:job )?application)?|(?:complete|finish)(?: (?:my|the|your))? application|apply(?: now| for (?:this|the) (?:job|position))?)[.!\s]*$/iu

const APPLICATION_FIELD_HINT =
  /\b(?:name|first[_-]?name|last[_-]?name|given-name|family-name|resume|cv|cover[_-]?letter)\b/iu

const APPLICATION_CONTEXT = /\b(?:application|resume|cv|cover letter)\b/iu

const CONTROL_SELECTOR = 'button,input[type="submit"],input[type="button"],[role="button"]'

function deepElements(root: ParentNode, selector: string): Element[] {
  const elements = [...root.querySelectorAll(selector)]
  for (const host of root.querySelectorAll("*"))
    if (host.shadowRoot) elements.push(...deepElements(host.shadowRoot, selector))
  return elements
}

function isVisible(element: Element): boolean {
  const style = getComputedStyle(element)
  return (
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    element.getClientRects().length > 0
  )
}

function visibleText(root: ParentNode): string {
  const parts: string[] = []
  for (const node of root.childNodes) {
    if (node instanceof Text) {
      parts.push(node.textContent ?? "")
      continue
    }
    if (
      !(node instanceof HTMLElement) ||
      ["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"].includes(node.tagName)
    )
      continue
    const style = getComputedStyle(node)
    if (
      style.display === "none" ||
      ["hidden", "collapse"].includes(style.visibility) ||
      Number(style.opacity || "1") === 0 ||
      (style.display !== "contents" && !node.getClientRects().length)
    )
      continue
    const block = !["inline", "inline-block", "contents"].includes(style.display)
    if (block) parts.push("\n")
    parts.push(visibleText(node))
    if (node.shadowRoot) parts.push(visibleText(node.shadowRoot))
    if (block) parts.push("\n")
  }
  return parts.join(" ")
}

function elementText(element: Element): string {
  const direct = element.textContent?.trim()
  if (direct) return direct
  const slotted: string[] = []
  for (const slot of element.querySelectorAll("slot")) {
    for (const node of slot.assignedNodes({ flatten: true })) {
      if (node.textContent) slotted.push(node.textContent)
    }
  }
  if (slotted.length) return slotted.join(" ")
  return element instanceof HTMLElement ? (element.innerText ?? "") : ""
}

function labelOf(element: Element): string {
  const raw =
    element.getAttribute("aria-label") ||
    (element instanceof HTMLInputElement ? element.value : elementText(element)) ||
    ""
  return raw.replace(/\s+/gu, " ").trim()
}

function closestComposed(element: Element, selector: string): Element | null {
  for (let cur: Element | null = element; cur; ) {
    const match = cur.closest(selector)
    if (match) return match
    const root = cur.getRootNode()
    cur = root instanceof ShadowRoot ? root.host : null
  }
  return null
}

function isFinalControl(doc: Document, control: Element | null, form: HTMLFormElement | null): boolean {
  if (!control || !FINAL_LABEL.test(labelOf(control))) return false
  const root: ParentNode =
    form ?? closestComposed(control, 'form,[role="form"]') ?? doc
  const step = doc
    .querySelector('[aria-current="step"]')
    ?.textContent?.match(/\b(\d+)\s*(?:of|\/)\s*(\d+)\b/iu)
  if (step && Number(step[1]) < Number(step[2])) return false
  const fields = deepElements(root, "input,textarea,select,[contenteditable=true]")
  if (
    fields.some(
      (field) =>
        field instanceof HTMLInputElement &&
        field.type === "password" &&
        !field.disabled &&
        isVisible(field),
    )
  )
    return false
  const applicationFields = fields.some((field) => {
    if (
      field instanceof HTMLInputElement &&
      ["hidden", "submit", "button", "checkbox", "radio"].includes(field.type)
    )
      return false
    const identity = [
      field.getAttribute("name"),
      field.getAttribute("id"),
      field.getAttribute("autocomplete"),
      field.getAttribute("aria-label"),
    ].join(" ")
    return (
      (field instanceof HTMLInputElement && field.type === "file") ||
      APPLICATION_FIELD_HINT.test(identity)
    )
  })
  const label = labelOf(control)
  if (/^(?:submit|send)[.!\s]*$/iu.test(label) && !APPLICATION_CONTEXT.test(visibleText(root)))
    return false
  return applicationFields || Boolean(form && /\bapplication\b/iu.test(label))
}

export function installPersonSendObserver(options: PersonSendObserverOptions): () => void {
  const doc = options.doc ?? document
  let intent: {
    form: HTMLFormElement | null
    control: Element | null
    at: number
    reported: boolean
  } | null = null

  const onKeydown = (event: KeyboardEvent): void => {
    if (!options.isActive() || !event.isTrusted || event.key !== "Enter") return
    const input = event
      .composedPath()
      .find((target) => target instanceof HTMLInputElement)
    if (input instanceof HTMLInputElement && input.form)
      intent = { form: input.form, control: null, at: Date.now(), reported: false }
  }

  const onAction = (event: Event): void => {
    if (!options.isActive() || !event.isTrusted) return
    const isSubmit = event.type === "submit"
    const submitter =
      isSubmit && "submitter" in event && event.submitter instanceof Element
        ? event.submitter
        : null
    const control =
      submitter ??
      event
        .composedPath()
        .find((target) => target instanceof Element && target.matches(CONTROL_SELECTOR))
    if (!(control instanceof Element)) return
    const form =
      isSubmit && event.target instanceof HTMLFormElement
        ? event.target
        : control instanceof HTMLButtonElement || control instanceof HTMLInputElement
          ? control.form
          : null
    const now = Date.now()
    if (isSubmit) {
      if (
        !intent ||
        now - intent.at > 2_000 ||
        (intent.form !== form && intent.control !== control)
      )
        return
      if (intent.reported) return
    }
    if (!isFinalControl(doc, control, form)) return
    intent = { form, control, at: now, reported: true }
    options.onPressed({ pressedAt: now, origin: doc.defaultView?.location.origin ?? "" })
  }

  doc.addEventListener("keydown", onKeydown, true)
  doc.addEventListener("click", onAction, true)
  doc.addEventListener("submit", onAction, true)
  return () => {
    doc.removeEventListener("keydown", onKeydown, true)
    doc.removeEventListener("click", onAction, true)
    doc.removeEventListener("submit", onAction, true)
  }
}
