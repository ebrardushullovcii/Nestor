import { JSDOM } from "jsdom"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  installPersonSendObserver,
  type PersonSendPress,
} from "../src/content/person-send-observer"

afterEach(() => {
  vi.unstubAllGlobals()
})

function mountForm(html: string) {
  const dom = new JSDOM(`<!doctype html>${html}`, {
    url: "https://jobs.employer.test/apply",
  })
  const { window } = dom
  vi.stubGlobal("getComputedStyle", window.getComputedStyle.bind(window))
  vi.stubGlobal("Element", window.Element)
  vi.stubGlobal("HTMLElement", window.HTMLElement)
  vi.stubGlobal("HTMLInputElement", window.HTMLInputElement)
  vi.stubGlobal("HTMLButtonElement", window.HTMLButtonElement)
  vi.stubGlobal("HTMLFormElement", window.HTMLFormElement)
  vi.stubGlobal("ShadowRoot", window.ShadowRoot)
  vi.stubGlobal("Text", window.Text)

  let simulateTrusted = false
  const wrappedListeners = new WeakMap<EventListener, EventListener>()
  const origAdd = window.document.addEventListener.bind(window.document)
  const origRemove = window.document.removeEventListener.bind(window.document)

  window.document.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (!listener) return
    if (typeof listener !== "function") return origAdd(type, listener, options)
    const wrapped: EventListener = (event) => {
      const forwarded = simulateTrusted
        ? new Proxy(event, {
            get(target, prop) {
              if (prop === "isTrusted") return true
              const value = Reflect.get(target, prop, target)
              return typeof value === "function" ? value.bind(target) : value
            },
          })
        : event
      listener.call(window.document, forwarded)
    }
    wrappedListeners.set(listener, wrapped)
    return origAdd(type, wrapped, options)
  }) as typeof window.document.addEventListener

  window.document.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (!listener) return
    const actual =
      typeof listener === "function" ? (wrappedListeners.get(listener) ?? listener) : listener
    return origRemove(type, actual, options)
  }) as typeof window.document.removeEventListener

  const presses: PersonSendPress[] = []
  const stop = installPersonSendObserver({
    doc: window.document,
    isActive: () => true,
    onPressed: (press) => presses.push(press),
  })

  for (const form of window.document.querySelectorAll("form")) {
    form.addEventListener("submit", (event) => event.preventDefault())
  }

  const click = (selector: string, trusted = true) => {
    const target = window.document.querySelector(selector)
    if (!target) throw new Error(`Missing test element: ${selector}`)
    simulateTrusted = trusted
    try {
      target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, composed: true }))
    } finally {
      simulateTrusted = false
    }
  }

  return {
    dom,
    window,
    presses,
    click,
    dispose: () => {
      stop()
      dom.window.close()
    },
  }
}

describe("person-send-observer multilingual & native submit detection", () => {
  it.each([
    ["English: Submit application", "full_name", "Submit application"],
    ["English: Apply now", "first_name", "Apply now"],
    ["English: Send my application", "full_name", "Send my application"],
    ["German: Bewerbung absenden", "vorname", "Bewerbung absenden"],
    ["German: Jetzt bewerben", "vorname", "Jetzt bewerben"],
    ["German: Bewerben", "nachname", "Bewerben"],
    ["German: Bewerbung senden", "vorname", "Bewerbung senden"],
    ["French: Envoyer ma candidature", "prenom", "Envoyer ma candidature"],
    ["French: Soumettre ma candidature", "prenom", "Soumettre ma candidature"],
    ["French: Postuler", "nom", "Postuler"],
    ["French: Candidater", "prenom", "Candidater"],
    ["Albanian: Apliko", "emri", "Apliko"],
    ["Albanian: Dërgo aplikimin", "emri", "Dërgo aplikimin"],
    ["Albanian: Dergo aplikimin", "mbiemri", "Dergo aplikimin"],
    ["Spanish: Enviar solicitud", "nombre", "Enviar solicitud"],
    ["Spanish/Portuguese: Enviar candidatura", "nombre", "Enviar candidatura"],
    ["Spanish: Postularme", "apellido", "Postularme"],
    ["Italian: Invia candidatura", "cognome", "Invia candidatura"],
    ["Italian: Candidati", "cognome", "Candidati"],
    ["Dutch: Solliciteren", "voornaam", "Solliciteren"],
    ["Dutch: Sollicitatie versturen", "achternaam", "Sollicitatie versturen"],
  ])("recognizes %s on non-native role/type=button controls", (_caseName, fieldName, label) => {
    const harness = mountForm(`
      <div role="form">
        <input name="${fieldName}" value="Candidate">
        <button id="send-btn" type="button">${label}</button>
      </div>
    `)
    try {
      harness.click("#send-btn")
      expect(harness.presses).toHaveLength(1)
      expect(harness.presses[0]?.origin).toBe("https://jobs.employer.test")
    } finally {
      harness.dispose()
    }
  })

  it.each([
    ["German: Absenden", "vorname", "Absenden"],
    ["German: Senden", "vorname", "Senden"],
    ["French: Envoyer", "prenom", "Envoyer"],
    ["French: Soumettre", "prenom", "Soumettre"],
    ["Albanian: Dërgo", "emri", "Dërgo"],
    ["Albanian: Dergo", "emri", "Dergo"],
    ["Spanish/Portuguese: Enviar", "nombre", "Enviar"],
    ["Italian: Invia", "cognome", "Invia"],
    ["Dutch: Verzenden", "voornaam", "Verzenden"],
    ["English: Submit", "full_name", "Submit"],
  ])("recognizes generic send verb %s when inside an application form with document field", (_caseName, fieldName, label) => {
    const harness = mountForm(`
      <div role="form">
        <input name="${fieldName}" value="Candidate">
        <input type="file" name="cv">
        <button id="send-btn" type="button">${label}</button>
      </div>
    `)
    try {
      harness.click("#send-btn")
      expect(harness.presses).toHaveLength(1)
    } finally {
      harness.dispose()
    }
  })

  it("recognizes native <button type='submit'> and <input type='submit'> inside application forms", () => {
    const harness = mountForm(`
      <form id="f1" method="post">
        <input name="full_name" value="Alice">
        <button id="custom-native-btn" type="submit">Kandidatur einreichen</button>
      </form>
      <form id="f2" method="post">
        <input name="full_name" value="Alice">
        <input id="custom-native-input" type="submit" value="Confirm & Apply">
      </form>
      <form id="f3" method="post">
        <input name="full_name" value="Alice">
        <input id="default-native-input" type="submit">
      </form>
      <form id="f4" method="post">
        <button id="readonly-review-btn" type="submit">Bewerbung absenden</button>
      </form>
    `)
    try {
      harness.click("#custom-native-btn")
      expect(harness.presses).toHaveLength(1)
      harness.click("#custom-native-input")
      expect(harness.presses).toHaveLength(2)
      harness.click("#default-native-input")
      expect(harness.presses).toHaveLength(3)
      harness.click("#readonly-review-btn")
      expect(harness.presses).toHaveLength(4)
    } finally {
      harness.dispose()
    }
  })

  it.each([
    "Next",
    "Continue",
    "Back",
    "Previous",
    "Cancel",
    "Save draft",
    "Search",
    "Filter",
    "Apply filters",
    "Login",
    "Sign in",
    "Weiter",
    "Zurück",
    "Suivant",
    "Précédent",
    "Siguiente",
    "Avanti",
    "Volgende",
    "Vazhdo",
    "Kërko",
  ])("rejects non-submit navigation/search action %s even on native type='submit'", (label) => {
    const harness = mountForm(`
      <form method="post">
        <input name="full_name" value="Alice">
        <input type="file" name="resume">
        <button id="nav-btn" type="submit">${label}</button>
        <input id="nav-input" type="submit" value="${label}">
      </form>
    `)
    try {
      harness.click("#nav-btn")
      harness.click("#nav-input")
      expect(harness.presses).toHaveLength(0)
    } finally {
      harness.dispose()
    }
  })

  it("rejects mid-wizard step forms and non-application search forms", () => {
    const wizard = mountForm(`
      <div aria-current="step">Schritt 1 von 3</div>
      <form method="post">
        <input name="vorname" value="Alice">
        <button id="wizard-submit" type="submit">Bewerbung absenden</button>
      </form>
    `)
    try {
      wizard.click("#wizard-submit")
      expect(wizard.presses).toHaveLength(0)
    } finally {
      wizard.dispose()
    }

    const search = mountForm(`
      <form method="get">
        <input name="q" value="engineer">
        <button id="search-go" type="submit">Go</button>
      </form>
    `)
    try {
      search.click("#search-go")
      expect(search.presses).toHaveLength(0)
    } finally {
      search.dispose()
    }
  })
})
