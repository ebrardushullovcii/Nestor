import type { Locator } from "playwright";
import type { ApplyWriteResult } from "@nestor/contracts";
import { evaluatePresent } from "./present-control";
import { controlResultState } from "./control-result-state";

export interface TextControlMetadata {
  autocomplete: string;
  name: string;
  id: string;
  label: string;
  placeholder: string;
  lookup: boolean;
}

/**
 * Inspect metadata and, when the control is not a lookup combobox, replace its
 * text in the same DOM evaluation so plain fields avoid an extra CDP round-trip.
 */
export async function inspectAndReplacePlainFieldText(
  locator: Locator,
  value: string,
): Promise<
  | { lookup: true; metadata: TextControlMetadata }
  | { lookup: false; metadata: TextControlMetadata; write: () => Promise<ApplyWriteResult> }
> {
  const outcome = await evaluatePresent(
    locator,
    (element, text) => {
      const input = element instanceof HTMLInputElement ? element : null;
      const metadata: TextControlMetadata = {
        autocomplete: input?.autocomplete ?? "",
        name: input?.name ?? "",
        id: element.id,
        label:
          input?.labels?.[0]?.textContent ??
          element.getAttribute("aria-label") ??
          "",
        placeholder: input?.placeholder ?? "",
        lookup:
          element.getAttribute("role") === "combobox" ||
          ["list", "both", "inline"].includes(
            element.getAttribute("aria-autocomplete") ?? "",
          ) ||
          ["listbox", "true"].includes(
            element.getAttribute("aria-haspopup") ?? "",
          ) ||
          element.hasAttribute("aria-controls") ||
          element.hasAttribute("aria-owns"),
      };
      if (metadata.lookup) return { lookup: true as const, metadata };
      const field = element as HTMLElement;
      field.focus({ preventScroll: true });
      if (
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement
      ) {
        if (
          element.type !== "date" &&
          element.type !== "month" &&
          element.type !== "number"
        )
          element.select();
        const prototype =
          element instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
          element,
          text,
        );
      } else if (field.isContentEditable) {
        const document = field.ownerDocument;
        const selection = document.getSelection();
        const range = document.createRange();
        range.selectNodeContents(field);
        selection?.removeAllRanges();
        selection?.addRange(range);
        const edit = (
          inputType: "insertText" | "insertParagraph" | "deleteContent",
          data: string | null = null,
        ) => {
          const current = selection?.rangeCount
            ? selection.getRangeAt(0)
            : null;
          const proceed = field.dispatchEvent(
            new InputEvent("beforeinput", {
              bubbles: true,
              cancelable: true,
              composed: true,
              inputType,
              data,
              targetRanges: current ? [new StaticRange(current)] : [],
            }),
          );
          if (proceed)
            document.execCommand(
              inputType === "deleteContent" ? "delete" : inputType,
              false,
              data ?? undefined,
            );
        };
        if (text.length === 0) edit("deleteContent");
        text.split(/\r\n?|\n/u).forEach((line, index) => {
          if (index > 0) edit("insertParagraph");
          if (line.length > 0) edit("insertText", line);
        });
        return { lookup: false as const, metadata };
      } else {
        throw new Error("That control is not a text input; observe again.");
      }
      field.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertReplacementText",
          data: text,
        }),
      );
      field.dispatchEvent(new Event("change", { bubbles: true }));
      return { lookup: false as const, metadata };
    },
    value,
  );
  if (outcome.lookup) return outcome;
  return {
    lookup: false,
    metadata: outcome.metadata,
    write: async () => {
      const controlState = await controlResultState(locator);
      const observedValue =
        controlState.value !== undefined
          ? controlState.value
          : await evaluatePresent(
              locator,
              (element) =>
                element instanceof HTMLInputElement ||
                element instanceof HTMLTextAreaElement
                  ? element.value
                  : null,
              undefined,
            );
      return {
        ok: true,
        observedValue: observedValue ?? controlState.value ?? "",
        controlState,
      };
    },
  };
}

/** Bind replacement to the element, including when browser focus stays elsewhere. */
export async function replaceFieldText(
  locator: Locator,
  value: string,
): Promise<ApplyWriteResult> {
  await evaluatePresent(
    locator,
    (element, text) => {
      const field = element as HTMLElement;
      field.focus({ preventScroll: true });
      if (
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement
      ) {
        // Use the native setter so controlled inputs receive a real value change,
        // rather than updating React's cached value before the input event.
        if (
          element.type !== "date" &&
          element.type !== "month" &&
          element.type !== "number"
        )
          element.select();
        const prototype =
          element instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
          element,
          text,
        );
      } else if (field.isContentEditable) {
        // Replace what the editor holds the way typing does: each step first
        // goes to the editor as a cancelable beforeinput, and when the editor
        // leaves it to the browser, the browser's own editing command applies
        // it. Line breaks become the editor's paragraphs. (Setting textContent
        // showed an email's greeting, paragraphs and signature as one block.)
        const document = field.ownerDocument;
        const selection = document.getSelection();
        const range = document.createRange();
        range.selectNodeContents(field);
        selection?.removeAllRanges();
        selection?.addRange(range);
        const edit = (
          inputType: "insertText" | "insertParagraph" | "deleteContent",
          data: string | null = null,
        ) => {
          const current = selection?.rangeCount
            ? selection.getRangeAt(0)
            : null;
          const proceed = field.dispatchEvent(
            new InputEvent("beforeinput", {
              bubbles: true,
              cancelable: true,
              composed: true,
              inputType,
              data,
              targetRanges: current ? [new StaticRange(current)] : [],
            }),
          );
          if (proceed)
            document.execCommand(
              inputType === "deleteContent" ? "delete" : inputType,
              false,
              data ?? undefined,
            );
        };
        if (text.length === 0) edit("deleteContent");
        text.split(/\r\n?|\n/u).forEach((line, index) => {
          if (index > 0) edit("insertParagraph");
          if (line.length > 0) edit("insertText", line);
        });
        return;
      } else {
        throw new Error("That control is not a text input; observe again.");
      }
      field.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertReplacementText",
          data: text,
        }),
      );
      field.dispatchEvent(new Event("change", { bubbles: true }));
    },
    value,
  );
  const controlState = await controlResultState(locator);
  const observedValue =
    controlState.value !== undefined
      ? controlState.value
      : await evaluatePresent(
          locator,
          (element) =>
            element instanceof HTMLInputElement ||
            element instanceof HTMLTextAreaElement
              ? element.value
              : null,
          undefined,
        );
  return {
    ok: true,
    // An editor reads back as the lines it now holds, breaks kept.
    observedValue: observedValue ?? controlState.value ?? "",
    controlState,
  };
}
