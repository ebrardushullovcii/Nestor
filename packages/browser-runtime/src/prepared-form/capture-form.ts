import type { Page } from "playwright";
import { createHash } from "node:crypto";
import { withBrowserReadLiveness } from "../page/browser-read-liveness";
import {
  PreparedFormSnapshotSchema,
  type PreparedFormSnapshot,
} from "@nestor/contracts";

export const PREPARED_FORM_FIELDS_SELECTOR =
  "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]),textarea,select";

export interface RawPreparedFormCapture {
  url: string;
  structure: string;
  step?: PreparedFormSnapshot["step"];
  fields: Array<{
    type: string;
    value: string;
    checked: boolean;
    selected: string[];
    files: Array<{
      name: string;
      type: string;
      size: number;
      sha256: string;
    }>;
    disabled: boolean;
    readOnly: boolean;
  }>;
}

/**
 * Self-contained browser-side collector for supported native forms so both
 * Playwright and the desktop embedded browser run the exact same DOM read
 * without reattaching automation to a person-held page.
 */
export async function collectPreparedFormInDocument(
  selector: string,
): Promise<RawPreparedFormCapture | null> {
  const url = new URL(location.href);
  if (url.username || url.password || url.search || url.hash) return null;
  // Custom widgets, frame state and credentials need the original page.
  if (
    document.querySelector(
      "input[type=password],input[autocomplete=one-time-code],input[autocomplete=username],[contenteditable=true],[role=combobox]:not(select),[role=listbox]:not(select),[role=switch]:not(input),[role=checkbox]:not(input),[role=radio]:not(input),input[autocomplete=current-password],input[autocomplete=new-password]",
    )
  )
    return null;
  if (
    /captcha|not a robot|verify (?:that )?you are human/iu.test(
      document.body?.innerText ?? "",
    )
  )
    return null;
  const controls = [
    ...document.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >(selector),
  ];
  if (!controls.length || controls.length > 200) return null;
  // Fields inside shadow roots or custom form elements are invisible to
  // this capture, so a refill could read back exact while losing them.
  const hidesFields = (root: Document | ShadowRoot): boolean =>
    [...root.querySelectorAll("*")].some((element) => {
      if (
        element.localName.includes("-") &&
        ((
          customElements.get(element.localName) as
            | { formAssociated?: boolean }
            | undefined
        )?.formAssociated ||
          (root !== document && !element.shadowRoot))
      )
        return true;
      const shadow = element.shadowRoot;
      return Boolean(
        shadow &&
        (shadow.querySelector(
          `${selector},[contenteditable],[role=textbox],[role=combobox],[role=spinbutton],[role=slider]`,
        ) ||
          hidesFields(shadow)),
      );
    });
  if (hidesFields(document)) return null;
  const native = new Set([
    "INPUT",
    "TEXTAREA",
    "SELECT",
    "BUTTON",
    "FIELDSET",
    "OUTPUT",
    "OBJECT",
  ]);
  if (
    [...document.forms].some((form) =>
      [...form.elements].some((element) => !native.has(element.tagName)),
    )
  )
    return null;
  // A custom element without an open root may hold a closed one, or upgrade
  // later. Inside the area that holds the fields, keep the original page.
  let area: Element | null = controls[0]!.form ?? controls[0]!.parentElement;
  while (area && !controls.every((control) => area!.contains(control)))
    area = area.parentElement;
  if (
    [...(area ?? document.documentElement).querySelectorAll("*")].some(
      (element) => element.localName.includes("-") && !element.shadowRoot,
    )
  )
    return null;
  if (
    controls.some((control) =>
      /password|passwd|captcha|csrf|token|secret|session|otp|credential/iu.test(
        `${control.name} ${control.id} ${control.autocomplete}`,
      ),
    )
  )
    return null;
  const digest = async (bytes: ArrayBuffer) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  if (
    controls.some(
      (control) =>
        control instanceof HTMLInputElement &&
        ![
          "text",
          "email",
          "tel",
          "url",
          "number",
          "date",
          "datetime-local",
          "month",
          "week",
          "time",
          "search",
          "checkbox",
          "radio",
          "file",
        ].includes(control.type),
    )
  )
    return null;
  const shape = controls.map((control) => ({
    tag: control.tagName,
    id: control.id,
    name: control.name,
    type: control.type,
    label: control.labels
      ? [...control.labels].map((label) => label.textContent?.trim()).join("|")
      : "",
    options:
      control instanceof HTMLSelectElement
        ? [...control.options].map((option) => [option.value, option.text])
        : [],
    disabled: control.disabled,
    readOnly: "readOnly" in control && control.readOnly,
  }));
  // The same fields can all exist on step 1 and on the final review.
  // Record only the ordinal from an unambiguous step list inside this form.
  const markers = area?.querySelectorAll('[aria-current="step"]');
  const marker = markers?.length === 1 ? markers[0] : undefined;
  const list = marker?.closest('ol,ul,[role="list"]');
  const items = list
    ? [...list.children].filter((item) => item.matches('li,[role="listitem"]'))
    : [];
  const index = marker ? items.findIndex((item) => item.contains(marker)) : -1;
  return {
    url: location.href,
    ...(index >= 0 && items.length > 1
      ? { step: { index: index + 1, total: items.length } }
      : {}),
    structure: JSON.stringify({
      shape,
      // Never replay hidden state. Changed tokens or wizard answers keep
      // the original page instead of passing an incomplete reconstruction.
      hidden: [
        ...document.querySelectorAll<HTMLInputElement>("input[type=hidden]"),
      ].map((input) => [input.name, input.value]),
      title: document.title,
      steps: [
        ...document.querySelectorAll("h1,h2,button,input[type=submit]"),
      ].map(
        (element) =>
          element.textContent?.trim() || element.getAttribute("value"),
      ),
    }),
    fields: await Promise.all(
      controls.map(async (control) => ({
        type: control.type,
        value: control.type === "file" ? "" : control.value,
        checked: control instanceof HTMLInputElement && control.checked,
        selected:
          control instanceof HTMLSelectElement
            ? [...control.selectedOptions].map((option) => option.value)
            : [],
        files:
          control instanceof HTMLInputElement
            ? await Promise.all(
                [...(control.files ?? [])].map(async (file) => ({
                  name: file.name,
                  type: file.type,
                  size: file.size,
                  sha256: await digest(await file.arrayBuffer()),
                })),
              )
            : [],
        disabled: control.disabled,
        readOnly: "readOnly" in control && control.readOnly,
      })),
    ),
  };
}

export function finalizePreparedFormCapture(
  captured: RawPreparedFormCapture | null,
): PreparedFormSnapshot | null {
  if (!captured) return null;
  // Structure includes hidden values only while hashing in main. Persist only
  // its digest: never a CSRF token, hidden answer, cookie or session value.
  return PreparedFormSnapshotSchema.parse({
    ...captured,
    structure: createHash("sha256").update(captured.structure).digest("hex"),
  });
}

export async function capturePreparedForm(
  page: Page,
): Promise<PreparedFormSnapshot | null> {
  return withBrowserReadLiveness(page, () => capturePreparedFormOnPage(page));
}

async function capturePreparedFormOnPage(
  page: Page,
): Promise<PreparedFormSnapshot | null> {
  if (page.isClosed() || page.frames().length !== 1) return null;
  const captured = await page.evaluate(
    collectPreparedFormInDocument,
    PREPARED_FORM_FIELDS_SELECTOR,
  );
  return finalizePreparedFormCapture(captured);
}
