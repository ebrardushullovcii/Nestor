// Observes the person's own trusted press of a final application control in a held tab,
// matching packages/browser-runtime/src/sending/person-submission-observer.ts. Runs in the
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
  /^(?:submit(?: (?:my|the|your))?(?: (?:job )?application)?|send(?: (?:my|the|your))?(?: (?:job )?application)?|(?:complete|finish)(?: (?:my|the|your))? application|apply(?: now| for (?:this|the) (?:job|position))?|bewerbung absenden|absenden|jetzt bewerben|bewerben|bewerbung senden|senden|envoyer(?: (?:ma|la|votre))? candidature|soumettre(?: (?:ma|la|votre))? candidature|postuler(?: maintenant)?|candidater|envoyer|soumettre|apliko(?: tani)?|d[eë]rgo aplikimin|d[eë]rgo|enviar(?: (?:mi|la|tu))? solicitud|enviar(?: (?:mi|la|a|minha))? candidatura|postularme(?: ahora)?|enviar|invia(?: la)? candidatura|candidati(?: ora)?|invia|(?:nu )?solliciteren|sollicitatie versturen|verzenden)[.!\s]*$/iu

const GENERIC_SEND_LABEL =
  /^(?:submit|send|absenden|senden|envoyer|soumettre|d[eë]rgo|enviar|invia|verzenden)[.!\s]*$/iu

const EXPLICIT_APPLICATION_LABEL =
  /(?:^|[^\p{L}\p{N}])(?:application|bewerbung|jetzt bewerben|candidature|aplikim(?:in)?|apliko|solicitud|candidatura|postularme|sollicitatie|solliciteren)(?:$|[^\p{L}\p{N}])/iu

// Step, navigation and review buttons: a native type="submit" "Review" or "Preview" moves to the
// next step of a multi-step form, it does not send the application.
const NON_SUBMIT_LABEL =
  /(?:^|[^\p{L}\p{N}])(?:next|continue|back|previous|cancel|review|preview|save(?:\s+(?:as|a))?\s+draft|save\s*(?:&|and)\s*continue|search|filter|filters|apply\s+filters?|log\s*in|login|sign\s*in|sign\s*up|register|weiter|zur[uü]ck|abbrechen|suchen|entwurf\s+speichern|(?:[uü]ber)?pr[uü]fen|(?:ueber)?pruefen|suivant|pr[eé]c[eé]dent|annuler|rechercher|v[eé]rifier|siguiente|anterior|cancelar|buscar|revisar|avanti|indietro|annulla|cerca|rivedi|volgende|vorige|annuleren|zoeken|controleren|vazhdo|k[eë]rko|kthehu|anulo|shqyrto)(?:$|[^\p{L}\p{N}])/iu

const APPLICATION_FIELD_HINT =
  /(?:^|[^\p{L}\p{N}])(?:name|first[_-]?name|last[_-]?name|given[-_]?name|family[-_]?name|full[-_]?name|resume|cv|cover[_-]?letter|vorname|nachname|lebenslauf|anschreiben|bewerbung|pr[eé]nom|nom|candidature|emri|mbiemri|aplikim|nombre|apellido|solicitud|candidatura|curr[ií]cul[ou]m?|cognome|voornaam|achternaam|sollicitatie)(?:$|[^\p{L}\p{N}])/iu

const APPLICATION_DOCUMENT_FIELD_HINT =
  /(?:^|[^\p{L}\p{N}])(?:resume|cv|cover[_-]?letter|lebenslauf|anschreiben|bewerbung|candidature|aplikim|solicitud|candidatura|curr[ií]cul[ou]m?|sollicitatie)(?:$|[^\p{L}\p{N}])/iu

const APPLICATION_CONTEXT =
  /(?:^|[^\p{L}\p{N}])(?:application|resume|cv|cover\s+letter|bewerbung|lebenslauf|anschreiben|candidature|lettre\s+de\s+motivation|aplikim(?:i|in)?|solicitud|candidatura|curr[ií]cul[ou]m?|sollicitatie|motivatiebrief)(?:$|[^\p{L}\p{N}])/iu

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

function isNativeSubmitControl(
  control: Element,
  form: HTMLFormElement | null,
  isSubmitEvent: boolean,
): boolean {
  if (!form) return false
  if (control instanceof HTMLInputElement) return control.type === "submit"
  if (control instanceof HTMLButtonElement) {
    const declaredType = control.getAttribute("type")?.trim().toLowerCase()
    return declaredType === "submit" || (isSubmitEvent && control.type === "submit")
  }
  return false
}

/**
 * The browser's own constraint validation will stop this press from submitting: a native submit
 * of a validating form that holds an invalid field. Reads `validity` instead of calling
 * `checkValidity()`, which would fire `invalid` events at the page.
 */
function nativeValidationBlocks(control: Element, form: HTMLFormElement | null): boolean {
  if (!form || form.hasAttribute("novalidate")) return false
  if (!(control instanceof HTMLButtonElement || control instanceof HTMLInputElement)) return false
  if (control.type !== "submit" && control.type !== "image") return false
  if (control.hasAttribute("formnovalidate")) return false
  return [...form.elements].some((field) => {
    const candidate = field as Element & { willValidate?: boolean; validity?: ValidityState }
    return candidate.willValidate === true && candidate.validity?.valid === false
  })
}

function isFinalControl(
  doc: Document,
  control: Element | null,
  form: HTMLFormElement | null,
  isSubmitEvent: boolean,
): boolean {
  if (!control) return false
  const label = labelOf(control)
  if (label && NON_SUBMIT_LABEL.test(label)) return false
  const nativeSubmit = isNativeSubmitControl(control, form, isSubmitEvent)
  const matchedLabel = FINAL_LABEL.test(label)
  if (!matchedLabel && !nativeSubmit) return false
  if (nativeSubmit && !label && !(control instanceof HTMLInputElement && control.type === "submit"))
    return false
  const root: ParentNode =
    form ?? closestComposed(control, 'form,[role="form"]') ?? doc
  const step = doc
    .querySelector('[aria-current="step"]')
    ?.textContent?.match(/\b(\d+)\s*(?:of|von|sur|de|di|van|nga|\/)\s*(\d+)\b/iu)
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
  let applicationFields = false
  let applicationDocumentFields = false
  for (const field of fields) {
    if (
      field instanceof HTMLInputElement &&
      ["hidden", "submit", "button", "checkbox", "radio"].includes(field.type)
    )
      continue
    const isFile = field instanceof HTMLInputElement && field.type === "file"
    const identity = [
      field.getAttribute("name"),
      field.getAttribute("id"),
      field.getAttribute("autocomplete"),
      field.getAttribute("aria-label"),
    ].join(" ")
    if (isFile || APPLICATION_FIELD_HINT.test(identity)) applicationFields = true
    if (isFile || APPLICATION_DOCUMENT_FIELD_HINT.test(identity))
      applicationDocumentFields = true
  }
  if (
    !nativeSubmit &&
    GENERIC_SEND_LABEL.test(label) &&
    !applicationDocumentFields &&
    !APPLICATION_CONTEXT.test(visibleText(root))
  )
    return false
  return (
    applicationFields ||
    Boolean(form && EXPLICIT_APPLICATION_LABEL.test(label)) ||
    (nativeSubmit && APPLICATION_CONTEXT.test(visibleText(root)))
  )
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
    if (!isFinalControl(doc, control, form, isSubmit)) return
    const report = () => {
      intent = { form, control, at: now, reported: true }
      options.onPressed({ pressedAt: now, origin: doc.defaultView?.location.origin ?? "" })
    }
    if (!isSubmit && nativeValidationBlocks(control, form)) {
      // The browser will refuse this submission and show its validation message, unless the
      // page's own click handler takes the press over (cancels the default and sends by script).
      // Nothing navigates before then, so the decision can wait for the click to finish.
      intent = { form, control, at: now, reported: false }
      const view = doc.defaultView ?? globalThis
      view.setTimeout(() => {
        if (event.defaultPrevented && options.isActive() && intent?.control === control && !intent.reported)
          report()
      }, 0)
      return
    }
    report()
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
