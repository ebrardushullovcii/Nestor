import type { BrowserContext, Page } from "playwright";
import { createHash } from "node:crypto";
import { allowPrepareOnlyRunNavigation } from "./playwright-application-flow";
import {
  PAGE_CONNECTION_IDLE_MS,
  withNavigationLiveness,
} from "./browser-navigation";
import { withBrowserReadLiveness } from "./browser-read-liveness";
import {
  PreparedFormSnapshotSchema,
  type ApplicationPageState,
  type PreparedFormAttachment,
  type PreparedFormSnapshot,
} from "@nestor/contracts";
export type { PreparedFormSnapshot } from "@nestor/contracts";

/**
 * Every file in the snapshot must resolve to exactly one resume or asset
 * record with the same name and bytes, or a restart could not refill it.
 */
export function describePreparedFormAttachments(
  snapshot: PreparedFormSnapshot,
  available: readonly PreparedFormAttachment[],
): PreparedFormAttachment[] | null {
  const descriptors: PreparedFormAttachment[] = [];
  for (const file of snapshot.fields.flatMap((field) => field.files)) {
    const matches = available.filter(
      (candidate) =>
        candidate.name === file.name &&
        candidate.sha256.toLowerCase() === file.sha256.toLowerCase(),
    );
    if (matches.length !== 1) return null;
    const matched = matches[0]!;
    if (
      !descriptors.some(
        (candidate) =>
          candidate.name === matched.name &&
          candidate.sha256.toLowerCase() === matched.sha256.toLowerCase(),
      )
    )
      descriptors.push(matched);
  }
  return descriptors;
}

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

export interface RecoveryFile {
  name: string;
  sha256?: string | undefined;
  load(): Promise<Uint8Array>;
}

export function matchRecoveryFile(
  files: readonly RecoveryFile[],
  saved: { name: string; sha256: string },
): RecoveryFile | null {
  const targetSha = saved.sha256.toLowerCase();
  const exact = files.filter(
    (file) =>
      file.name === saved.name &&
      file.sha256 !== undefined &&
      file.sha256.toLowerCase() === targetSha,
  );
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return null;
  const byName = files.filter((file) => file.name === saved.name);
  // Legacy snapshots carry no digest. The loaded bytes are still checked
  // against the captured size and SHA-256 before reaching the browser.
  return byName.length === 1 && byName[0]!.sha256 === undefined
    ? byName[0]!
    : null;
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
      ? [...control.labels]
          .map((label) => label.textContent?.trim())
          .join("|")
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

/** No model calls, clicks, navigation between steps, or submission. */
export async function restorePreparedForm(input: {
  context: BrowserContext;
  snapshot: PreparedFormSnapshot;
  files: readonly RecoveryFile[];
  guard(page: Page): Promise<unknown>;
  onProgress?(phase: "refilling" | "verifying"): void;
  /** Only a lost tab can accept a verified refill at an earlier step. */
  onStepReset?(step: NonNullable<ApplicationPageState["reopenedStep"]>): void;
  onFailure?(
    reason: "form_changed" | "attachment_unavailable" | "reopen_failed",
  ): void;
}): Promise<Page | null> {
  const creation = input.context.newPage();
  let page: Page | null = null;
  try {
    page = await creation;
    await input.guard(page);
    // This exact initial GET is ours, even when its path contains /apply.
    // Redirects remain guarded, and no later page navigation inherits it.
    allowPrepareOnlyRunNavigation(page, input.snapshot.url);
    const opened = page;
    await withNavigationLiveness(opened, () =>
      opened.goto(input.snapshot.url, {
        waitUntil: "domcontentloaded",
        timeout: 0,
      }),
    );
    const fresh = await capturePreparedForm(page);
    if (
      !fresh ||
      fresh.url !== input.snapshot.url ||
      fresh.structure !== input.snapshot.structure ||
      (input.snapshot.step && fresh.step?.total !== input.snapshot.step.total)
    )
      throw new Error("Form changed");
    const controls = page.locator(PREPARED_FORM_FIELDS_SELECTOR);
    input.onProgress?.("refilling");
    for (const [index, field] of input.snapshot.fields.entries()) {
      const control = controls.nth(index);
      if (field.disabled || field.readOnly) continue;
      if (field.type === "file") {
        const payloads = [];
        for (const savedFile of field.files) {
          const name = savedFile.name;
          const file = matchRecoveryFile(input.files, savedFile);
          if (!file) throw new Error("Attachment unavailable");
          const bytes = await file.load();
          if (
            bytes.byteLength !== savedFile.size ||
            createHash("sha256").update(bytes).digest("hex") !==
              savedFile.sha256
          )
            throw new Error("Attachment changed");
          payloads.push({
            name,
            mimeType: savedFile.type,
            buffer: Buffer.from(bytes),
          });
        }
        if (payloads.length)
          await control.setInputFiles(payloads, {
            timeout: PAGE_CONNECTION_IDLE_MS,
          });
      } else if (field.type === "checkbox" || field.type === "radio") {
        // Restore only changed native checked state; never click a control.
        await control.evaluate(
          (element, checked) => {
            const input = element as HTMLInputElement;
            Object.getOwnPropertyDescriptor(
              HTMLInputElement.prototype,
              "checked",
            )?.set?.call(input, checked);
            input.dispatchEvent(new Event("input", { bubbles: true }));
            input.dispatchEvent(new Event("change", { bubbles: true }));
          },
          field.checked,
          { timeout: PAGE_CONNECTION_IDLE_MS },
        );
      } else if (field.type.startsWith("select")) {
        await control.selectOption(field.selected, {
          timeout: PAGE_CONNECTION_IDLE_MS,
          force: true,
        });
      } else {
        await control.fill(field.value, {
          timeout: PAGE_CONNECTION_IDLE_MS,
          force: true,
        });
      }
    }
    input.onProgress?.("verifying");
    const restored = await capturePreparedForm(page);
    // Old snapshots have no position. A site may also have reset its own
    // wizard despite restoring every answer. Never click through it, unhide
    // disabled panels or treat a different position as an exact hibernation.
    const { step: saved, ...expected } = input.snapshot;
    if (!restored) throw new Error("Answers did not restore exactly");
    const { step: current, ...actual } = restored;
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      throw new Error("Answers did not restore exactly");
    if (saved) {
      if (!current || current.total !== saved.total) throw new Error("Form changed");
      if (current.index !== saved.index) {
        if (!input.onStepReset) throw new Error("Form changed");
        input.onStepReset({ saved, current });
      }
    }
    return page;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    input.onFailure?.(
      /Attachment/u.test(message)
        ? "attachment_unavailable"
        : ["Form changed", "Answers did not restore exactly"].includes(message)
          ? "form_changed"
          : "reopen_failed",
    );
    await page?.close({ runBeforeUnload: false }).catch(() => undefined);
    return null;
  }
}
