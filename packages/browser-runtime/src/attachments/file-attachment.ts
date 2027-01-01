import type { ApplyUploadFile } from "@nestor/contracts";
import type { ElementHandle, Locator, Page } from "playwright";
import {
  type AttachFileOutcome,
  resolveFirstElementHandle,
  readPostInputState,
  fileListChangedToHold,
  outcomeOf,
} from "./attach-file/input-state";

import { waitForFileChooserOnTrigger } from "./attach-file/file-chooser";
import { findAttachmentTarget } from "./attach-file/find-attachment-target";
import {
  findAssociatedFileInput,
  findDropPoint,
  readNestedFiles,
  describeUploadTrigger,
} from "./attach-file/custom-control-page";

interface AttachmentField {
  page: Page;
  input: Locator;
  inputHandle: ElementHandle<Element>;
  file: ApplyUploadFile;
}

/** Puts the file straight into a file input and reads what the input then holds. */
async function setFileOnInput(
  input: ElementHandle<Element>,
  file: ApplyUploadFile,
): Promise<AttachFileOutcome> {
  await input.setInputFiles(
    {
      name: file.name,
      mimeType: file.mimeType,
      buffer: Buffer.from(file.bytes),
    },
    { timeout: 0 },
  );
  return outcomeOf("input", await readPostInputState(input, file.name));
}

async function dropNearInput(
  { input, file }: AttachmentField,
  target: ElementHandle<Element>,
): Promise<AttachFileOutcome> {
  const before = await readPostInputState(input, file.name);
  const dropped = await dispatchSyntheticDrop(target, file);
  const state = await readPostInputState(input, file.name);
  return {
    methodUsed: "drop",
    dropDefaultPrevented: dropped.dropDefaultPrevented,
    heldInInput: state.heldInInput,
    fileStateChanged: fileListChangedToHold(before.files, state.files, file),
    targetDisconnected: dropped.targetDisconnected || state.targetDisconnected,
    boundInputField: state.boundInputField ?? before.boundInputField,
    boundInputNodeRef: state.boundInputNodeRef ?? before.boundInputNodeRef,
  };
}

async function attachToFileInput(
  field: AttachmentField,
): Promise<AttachFileOutcome> {
  const { page, input, inputHandle, file } = field;
  // HTML accept is a picker hint, already exposed in the page read.
  // Use the exact selected document and read the site's own validation.
  if (!file.method || file.method === "input")
    return setFileOnInput(inputHandle, file);
  // Bind to this input's own field, including a frame or open shadow root.
  // Never wander into another field or use a form's submit button as a chooser.
  const target = await inputHandle.evaluateHandle(
    findAttachmentTarget,
    file.method,
  );
  try {
    const element: ElementHandle<Element> | null = target.asElement();
    if (!element)
      throw new Error("This field has no reachable attachment target.");
    if (file.method !== "chooser") return await dropNearInput(field, element);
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
  } finally {
    await target.dispose();
  }
}

const onlyValue = (values: (string | null)[]) => {
  const unique = new Set(values.filter((value) => Boolean(value)));
  return unique.size === 1 ? [...unique][0] : undefined;
};

async function dropOnControl({
  input,
  inputHandle,
  file,
}: AttachmentField): Promise<AttachFileOutcome> {
  const readNested = () =>
    input.evaluateAll(readNestedFiles).catch(() => ({ files: [] }));
  const before = await readNested();
  const dropHandle = await inputHandle.evaluateHandle(findDropPoint);
  try {
    const zone = dropHandle.asElement();
    if (!zone) {
      throw new Error("This field has no reachable attachment target.");
    }
    const dropped = await dispatchSyntheticDrop(zone, file);
    const after = await readNested();
    const lowerName = file.name.toLowerCase();
    const matching = after.files.filter(
      (entry) => entry.name.toLowerCase() === lowerName,
    );
    const boundInputField = onlyValue(matching.map((entry) => entry.field));
    const boundInputNodeRef = onlyValue(matching.map((entry) => entry.nodeRef));
    return {
      methodUsed: "drop",
      dropDefaultPrevented: dropped.dropDefaultPrevented,
      heldInInput: matching.length > 0,
      fileStateChanged: fileListChangedToHold(before.files, after.files, file),
      targetDisconnected: dropped.targetDisconnected,
      ...(boundInputField ? { boundInputField } : {}),
      ...(boundInputNodeRef ? { boundInputNodeRef } : {}),
    };
  } finally {
    await dropHandle.dispose();
  }
}

/** A custom dropzone, button, label or shadow host rather than a file input. */
async function attachToCustomControl(
  field: AttachmentField,
): Promise<AttachFileOutcome> {
  const { page, input, inputHandle, file } = field;
  const control = await inputHandle.evaluate(describeUploadTrigger);
  if (!control.connected) {
    throw new Error("Stale control; observe again.");
  }
  if (control.isSubmitOrReset) {
    throw new Error(
      "This control submits or resets the form and cannot be used as an upload target.",
    );
  }
  if (file.method === "drop") return dropOnControl(field);
  if (control.isRemoval) {
    throw new Error("This control cannot be pressed as a file chooser.");
  }
  if (!file.method || file.method === "input") {
    // Look for a single unambiguous <input type="file"> owned by this trigger
    // (label.control, aria-controls/owns, descendant/shadow input, or exclusive
    // dropzone container) without crossing into a sibling field.
    const associated = await inputHandle.evaluateHandle(
      findAssociatedFileInput,
    );
    try {
      const fileInput = associated.asElement();
      if (fileInput) return await setFileOnInput(fileInput, file);
    } finally {
      await associated.dispose();
    }
  }
  // Fallback for custom dropzone triggers that open a programmatic file chooser
  // (e.g. `document.createElement('input')` + `.click()`) or explicit `method: "chooser"`.
  return waitForFileChooserOnTrigger(
    page,
    () => inputHandle.click({ timeout: 0, force: true }),
    file,
    { kind: "customTrigger", trigger: input },
  );
}

/** One attachment gesture. The caller owns ordering, retries and authorization. */
export async function attachFile(
  page: Page,
  input: Locator,
  file: ApplyUploadFile,
): Promise<AttachFileOutcome> {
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
    const field = { page, input, inputHandle, file };
    return isNativeFileInput
      ? await attachToFileInput(field)
      : await attachToCustomControl(field);
  } finally {
    await inputHandle.dispose().catch(() => undefined);
  }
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
