/** Installed in each document; observes trusted input, never sends or cancels it. */
function installPersonSubmissionObserver(tokens: {
  unbound: string | null;
  bound: string | null;
}): void {
  const pageWindow = window as unknown as Record<string, unknown>;
  const installation = tokens.bound
    ? "__nestorNativePersonSubmissionObserver"
    : "__nestorGuardPersonSubmissionObserver";
  if (pageWindow[installation]) return;
  pageWindow[installation] = tokens.bound ?? true;
  const deepElements = (root: ParentNode, selector: string): Element[] => {
    const elements = [...root.querySelectorAll(selector)];
    for (const host of root.querySelectorAll("*"))
      if (host.shadowRoot)
        elements.push(...deepElements(host.shadowRoot, selector));
    return elements;
  };
  const visible = (element: Element) => {
    const style = getComputedStyle(element);
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      element.getClientRects().length > 0
    );
  };
  const text = (root: ParentNode): string => {
    const parts: string[] = [];
    for (const node of root.childNodes) {
      if (node instanceof Text) {
        parts.push(node.textContent ?? "");
        continue;
      }
      if (
        !(node instanceof HTMLElement) ||
        ["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"].includes(node.tagName)
      )
        continue;
      const style = getComputedStyle(node);
      if (
        style.display === "none" ||
        ["hidden", "collapse"].includes(style.visibility) ||
        Number(style.opacity || "1") === 0 ||
        (style.display !== "contents" && !node.getClientRects().length)
      )
        continue;
      const block = !["inline", "inline-block", "contents"].includes(
        style.display,
      );
      if (block) parts.push("\n");
      parts.push(text(node));
      if (node.shadowRoot) parts.push(text(node.shadowRoot));
      if (block) parts.push("\n");
    }
    return parts.join(" ");
  };
  const bound = () => {
    try {
      return Boolean(
        pageWindow.__nestorNativePreparedApplication ||
        pageWindow.__nestorPreparedApplication ||
        sessionStorage.getItem("__nestorPreparedApplication"),
      );
    } catch {
      return false;
    }
  };
  // The same final-control rules as the Chrome Companion's observer
  // (apps/desktop/browser-extension/src/content/person-send-observer.ts):
  // the labels people press in English, German, French, Albanian, Spanish,
  // Portuguese, Italian and Dutch, and a form's native submit control.
  const FINAL_LABEL =
    /^(?:submit(?: (?:my|the|your))?(?: (?:job )?application)?|send(?: (?:my|the|your))?(?: (?:job )?application)?|(?:complete|finish)(?: (?:my|the|your))? application|apply(?: now| for (?:this|the) (?:job|position))?|bewerbung absenden|absenden|jetzt bewerben|bewerben|bewerbung senden|senden|envoyer(?: (?:ma|la|votre))? candidature|soumettre(?: (?:ma|la|votre))? candidature|postuler(?: maintenant)?|candidater|envoyer|soumettre|apliko(?: tani)?|d[eë]rgo aplikimin|d[eë]rgo|enviar(?: (?:mi|la|tu))? solicitud|enviar(?: (?:mi|la|a|minha))? candidatura|postularme(?: ahora)?|enviar|invia(?: la)? candidatura|candidati(?: ora)?|invia|(?:nu )?solliciteren|sollicitatie versturen|verzenden)[.!\s]*$/iu;
  const GENERIC_SEND_LABEL =
    /^(?:submit|send|absenden|senden|envoyer|soumettre|d[eë]rgo|enviar|invia|verzenden)[.!\s]*$/iu;
  const EXPLICIT_APPLICATION_LABEL =
    /(?:^|[^\p{L}\p{N}])(?:application|bewerbung|jetzt bewerben|candidature|aplikim(?:in)?|apliko|solicitud|candidatura|postularme|sollicitatie|solliciteren)(?:$|[^\p{L}\p{N}])/iu;
  // Step, navigation and review buttons: a native type="submit" "Review" or
  // "Preview" moves to the next step of a multi-step form, it sends nothing.
  const NON_SUBMIT_LABEL =
    /(?:^|[^\p{L}\p{N}])(?:next|continue|back|previous|cancel|review|preview|save(?:\s+(?:as|a))?\s+draft|save\s*(?:&|and)\s*continue|search|filter|filters|apply\s+filters?|log\s*in|login|sign\s*in|sign\s*up|register|weiter|zur[uü]ck|abbrechen|suchen|entwurf\s+speichern|(?:[uü]ber)?pr[uü]fen|(?:ueber)?pruefen|suivant|pr[eé]c[eé]dent|annuler|rechercher|v[eé]rifier|siguiente|anterior|cancelar|buscar|revisar|avanti|indietro|annulla|cerca|rivedi|volgende|vorige|annuleren|zoeken|controleren|vazhdo|k[eë]rko|kthehu|anulo|shqyrto)(?:$|[^\p{L}\p{N}])/iu;
  const APPLICATION_FIELD_HINT =
    /(?:^|[^\p{L}\p{N}])(?:name|first[_-]?name|last[_-]?name|given[-_]?name|family[-_]?name|full[-_]?name|resume|cv|cover[_-]?letter|vorname|nachname|lebenslauf|anschreiben|bewerbung|pr[eé]nom|nom|candidature|emri|mbiemri|aplikim|nombre|apellido|solicitud|candidatura|curr[ií]cul[ou]m?|cognome|voornaam|achternaam|sollicitatie)(?:$|[^\p{L}\p{N}])/iu;
  const APPLICATION_DOCUMENT_FIELD_HINT =
    /(?:^|[^\p{L}\p{N}])(?:resume|cv|cover[_-]?letter|lebenslauf|anschreiben|bewerbung|candidature|aplikim|solicitud|candidatura|curr[ií]cul[ou]m?|sollicitatie)(?:$|[^\p{L}\p{N}])/iu;
  const APPLICATION_CONTEXT =
    /(?:^|[^\p{L}\p{N}])(?:application|resume|cv|cover\s+letter|bewerbung|lebenslauf|anschreiben|candidature|lettre\s+de\s+motivation|aplikim(?:i|in)?|solicitud|candidatura|curr[ií]cul[ou]m?|sollicitatie|motivatiebrief)(?:$|[^\p{L}\p{N}])/iu;
  const elementText = (element: Element): string => {
    const direct = element.textContent?.trim();
    if (direct) return direct;
    const slotted: string[] = [];
    for (const slot of element.querySelectorAll("slot"))
      for (const node of slot.assignedNodes({ flatten: true }))
        if (node.textContent) slotted.push(node.textContent);
    if (slotted.length) return slotted.join(" ");
    return element instanceof HTMLElement ? (element.innerText ?? "") : "";
  };
  const labelOf = (element: Element): string =>
    (
      element.getAttribute("aria-label") ||
      (element instanceof HTMLInputElement
        ? element.value
        : elementText(element)) ||
      ""
    )
      .replace(/\s+/gu, " ")
      .trim();
  const closestComposed = (element: Element, selector: string) => {
    for (let at: Element | null = element; at; ) {
      const match = at.closest(selector);
      if (match) return match;
      const root = at.getRootNode();
      at = root instanceof ShadowRoot ? root.host : null;
    }
    return null;
  };
  const nativeSubmit = (
    control: Element,
    form: HTMLFormElement | null,
    submitEvent: boolean,
  ): boolean => {
    if (!form) return false;
    if (control instanceof HTMLInputElement) return control.type === "submit";
    if (!(control instanceof HTMLButtonElement)) return false;
    const declared = control.getAttribute("type")?.trim().toLowerCase();
    return declared === "submit" || (submitEvent && control.type === "submit");
  };
  // The browser's own constraint validation will stop this press: a native
  // submit of a validating form that holds an invalid field. Reads validity
  // rather than calling checkValidity(), which fires invalid events.
  const validationBlocks = (
    control: Element,
    form: HTMLFormElement | null,
  ): boolean => {
    if (!form || form.hasAttribute("novalidate")) return false;
    if (
      !(
        control instanceof HTMLButtonElement ||
        control instanceof HTMLInputElement
      ) ||
      (control.type !== "submit" && control.type !== "image") ||
      control.hasAttribute("formnovalidate")
    )
      return false;
    return [...form.elements].some((field) => {
      const candidate = field as Element & {
        willValidate?: boolean;
        validity?: ValidityState;
      };
      return (
        candidate.willValidate === true && candidate.validity?.valid === false
      );
    });
  };
  const finalControl = (
    control: Element | null,
    form: HTMLFormElement | null,
    submitEvent: boolean,
  ): boolean => {
    if (!control) return false;
    const label = labelOf(control);
    if (label && NON_SUBMIT_LABEL.test(label)) return false;
    const native = nativeSubmit(control, form, submitEvent);
    if (!FINAL_LABEL.test(label) && !native) return false;
    if (
      native &&
      !label &&
      !(control instanceof HTMLInputElement && control.type === "submit")
    )
      return false;
    const root: ParentNode =
      form ?? closestComposed(control, 'form,[role="form"]') ?? document;
    const step = document
      .querySelector('[aria-current="step"]')
      ?.textContent?.match(
        /\b(\d+)\s*(?:of|von|sur|de|di|van|nga|\/)\s*(\d+)\b/iu,
      );
    if (step && Number(step[1]) < Number(step[2])) return false;
    const fields = deepElements(
      root,
      "input,textarea,select,[contenteditable=true]",
    );
    if (
      fields.some(
        (field) =>
          field instanceof HTMLInputElement &&
          field.type === "password" &&
          !field.disabled &&
          visible(field),
      )
    )
      return false;
    let applicationFields = false;
    let documentFields = false;
    for (const field of fields) {
      if (
        field instanceof HTMLInputElement &&
        ["hidden", "submit", "button", "checkbox", "radio"].includes(field.type)
      )
        continue;
      const file = field instanceof HTMLInputElement && field.type === "file";
      const identity = [
        field.getAttribute("name"),
        field.getAttribute("id"),
        field.getAttribute("autocomplete"),
        field.getAttribute("aria-label"),
      ].join(" ");
      if (file || APPLICATION_FIELD_HINT.test(identity))
        applicationFields = true;
      if (file || APPLICATION_DOCUMENT_FIELD_HINT.test(identity))
        documentFields = true;
    }
    // Entry buttons, sign-ins and ordinary intermediate forms are not sends.
    // A read-only review form can still have an explicit final control.
    if (
      !native &&
      GENERIC_SEND_LABEL.test(label) &&
      !documentFields &&
      !APPLICATION_CONTEXT.test(text(root))
    )
      return false;
    return (
      applicationFields ||
      Boolean(form && EXPLICIT_APPLICATION_LABEL.test(label)) ||
      (native && APPLICATION_CONTEXT.test(text(root)))
    );
  };
  let intent: {
    form: HTMLFormElement | null;
    control: Element | null;
    at: number;
    reported: boolean;
  } | null = null;
  document.addEventListener(
    "keydown",
    (event) => {
      if (!event.isTrusted || event.key !== "Enter") return;
      const input = event
        .composedPath()
        .find((target) => target instanceof HTMLInputElement);
      if (input instanceof HTMLInputElement && input.form)
        intent = {
          form: input.form,
          control: null,
          at: Date.now(),
          reported: false,
        };
    },
    true,
  );
  const record = () => {
    const guard = pageWindow.__nestorPrepareOnlyMutationGuardV1 as
      | {
          finalActionAllowed?: boolean;
          sendPressedAt?: number;
          sendConfirmationBefore?: string[];
          sendOrigin?: string;
        }
      | undefined;
    const before = [text(document.body ?? document)];
    if (!tokens.bound) {
      if (!guard?.finalActionAllowed) return;
      guard.sendPressedAt = Date.now();
      guard.sendConfirmationBefore = before;
      guard.sendOrigin = location.origin;
    } else
      console.debug(
        tokens.bound + JSON.stringify({ confirmationBefore: before }),
      );
  };
  const observe = (event: Event) => {
    if (!event.isTrusted) return;
    const submit = event instanceof SubmitEvent ? event : null;
    const control =
      submit?.submitter ??
      event
        .composedPath()
        .find(
          (target) =>
            target instanceof Element &&
            target.matches(
              'button,input[type="submit"],input[type="button"],[role="button"]',
            ),
        );
    if (!(control instanceof Element)) return;
    if (!bound() && tokens.unbound) {
      if (
        /\b(?:submit|send[-_\s]*application|complete[-_\s]*application)\b/iu.test(
          labelOf(control),
        )
      )
        console.debug(tokens.unbound);
      return;
    }
    const form =
      submit?.target instanceof HTMLFormElement
        ? submit.target
        : control instanceof HTMLButtonElement ||
            control instanceof HTMLInputElement
          ? control.form
          : null;
    const now = Date.now();
    if (
      submit &&
      (!intent ||
        intent.reported ||
        now - intent.at > 2_000 ||
        (intent.form !== form && intent.control !== control))
    )
      return;
    if (!finalControl(control, form, Boolean(submit))) return;
    const report = () => {
      intent = { form, control, at: now, reported: true };
      record();
    };
    if (!submit && validationBlocks(control, form)) {
      // The browser will refuse this submission and show its validation
      // message, unless the page's own click handler takes the press over
      // (cancels the default and sends by script). Nothing navigates before
      // then, so the decision waits for the click to finish.
      intent = { form, control, at: now, reported: false };
      setTimeout(() => {
        if (
          event.defaultPrevented &&
          intent?.control === control &&
          !intent.reported
        )
          report();
      }, 0);
      return;
    }
    report();
  };
  document.addEventListener("click", observe, true);
  document.addEventListener("submit", observe, true);
}

/** The same semantic observer for native Electron and Playwright documents. */
export function personSubmissionObserverSource(
  tokens: { unbound: string | null; bound: string | null } = {
    unbound: null,
    bound: null,
  },
): string {
  return `(${installPersonSubmissionObserver.toString()})(${JSON.stringify(tokens)})`;
}
