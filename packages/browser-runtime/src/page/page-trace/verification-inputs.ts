import type { Frame, Locator, Page } from "playwright";
import { isDetachedFrameError } from "../visible-page-text";
import { isVerificationCodeControl } from "@nestor/contracts";

/** Read only field metadata. The desktop also runs this in native page frames. */
export function readVisibleVerificationInputs(elements?: Element[]) {
  const selector = "input:not([type='hidden'])";
  if (!elements) {
    const inputs: Element[] = [];
    const collect = (root: Document | ShadowRoot) => {
      inputs.push(...root.querySelectorAll(selector));
      for (const element of root.querySelectorAll("*"))
        if (element.shadowRoot) collect(element.shadowRoot);
    };
    collect(document);
    elements = inputs;
  }
  const visible = (element: Element): element is HTMLInputElement =>
    element instanceof HTMLInputElement &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== "hidden";
  const referencedText = (element: Element) => {
    const root = element.getRootNode();
    if (!(root instanceof Document || root instanceof ShadowRoot)) return "";
    return (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/u)
      .map((id) => root.getElementById(id)?.textContent)
      .join(" ");
  };
  const labelOf = (element: HTMLInputElement) => {
    const labelTexts: Array<string | null | undefined> = [
      element.getAttribute("aria-label"),
      referencedText(element),
    ];
    if (element.labels) {
      for (let index = 0; index < element.labels.length; index += 1) {
        labelTexts.push(element.labels[index]?.textContent);
      }
    }
    return labelTexts.join(" ");
  };
  const short = (element: HTMLInputElement) =>
    ["text", "tel", "number", "password"].includes(element.type) &&
    (element.maxLength === 1 ||
      ["numeric", "decimal"].includes(element.inputMode) ||
      /\b(?:character|digit)\s+\d+\s+of\s+\d+\b/iu.test(labelOf(element)));
  const formControl = `${selector}, textarea, select, [contenteditable='true'], [role='combobox'], [role='checkbox'], [role='radio']`;
  const belongsToAnotherField = (node: Element, peers: Element[]) =>
    node.matches(formControl) ||
    !!node.querySelector(formControl) ||
    (node instanceof HTMLLabelElement &&
      node.control !== null &&
      !peers.includes(node.control));
  const promptText = (node: Node): string => {
    if (node instanceof Text) return node.data.trim();
    if (
      !(node instanceof HTMLElement) ||
      node.matches(
        "script, style, template, [hidden], [aria-hidden='true'], [aria-live], [role='alert'], [role='status']",
      )
    )
      return "";
    const { display, visibility } = getComputedStyle(node);
    return display === "none" || visibility === "hidden"
      ? ""
      : node.innerText.trim();
  };
  const precedingPrompt = (group: Element, peers: Element[]) => {
    for (let node = group.previousSibling; node; node = node.previousSibling) {
      if (node instanceof Element && belongsToAnotherField(node, peers)) break;
      const text = promptText(node);
      if (text && text !== "*") return text;
    }
    return "";
  };
  const groups = new Map<
    Element,
    { prompt: string; segmented: boolean; hasOneTimeCode: boolean } | null
  >();
  return elements.flatMap((element, index) => {
    if (!visible(element)) return [];
    const groupLabels: string[] = [];
    let groupedShortInputs = false;
    let verificationCodeBox = false;
    if (short(element)) {
      for (
        let parent = element.parentElement;
        parent && parent !== document.body;
        parent = parent.parentElement
      ) {
        let group = groups.get(parent);
        if (group === undefined) {
          const peers = Array.from(parent.querySelectorAll(selector)).filter(
            visible,
          );
          // Crossing into a larger form must not extend a code group.
          if (
            !peers.every(short) ||
            Array.from(parent.children).some((child) => {
              const count = peers.filter((peer) => child.contains(peer)).length;
              return count > 1 && count < peers.length;
            })
          ) {
            groups.set(parent, null);
            break;
          }
          const segmented = peers.length > 1;
          const childPromptParts: string[] = [];
          for (let index = 0; index < parent.childNodes.length; index += 1) {
            const node = parent.childNodes[index]!;
            childPromptParts.push(
              node instanceof Element && belongsToAnotherField(node, peers)
                ? ""
                : promptText(node),
            );
          }
          const prompt = [
            parent.getAttribute("aria-label"),
            referencedText(parent),
            segmented ? precedingPrompt(parent, peers) : "",
            ...childPromptParts,
            ...(segmented ? peers.map(referencedText) : []),
          ]
            .join(" ")
            .trim();
          group = {
            prompt,
            segmented,
            hasOneTimeCode:
              segmented &&
              peers.some((peer) =>
                peer.autocomplete.split(/\s+/u).includes("one-time-code"),
              ),
          };
          groups.set(parent, group);
        }
        if (group === null) break;
        verificationCodeBox ||= group.hasOneTimeCode;
        if (group.prompt) {
          groupLabels.push(group.prompt);
          groupedShortInputs ||= group.segmented;
        }
      }
    }
    return [
      {
        index,
        autocomplete: element.autocomplete,
        name: element.name,
        id: element.id,
        label: labelOf(element),
        placeholder: element.placeholder,
        maxLength: element.maxLength,
        groupLabel: groupLabels.join(" "),
        groupedShortInputs,
        verificationCodeBox,
      },
    ];
  });
}

export async function frameVerificationMasks(frame: Frame): Promise<Locator[]> {
  const fields = frame.locator("input:not([type='hidden'])");
  const inputs = await fields.evaluateAll(readVisibleVerificationInputs);
  return inputs
    .filter(isVerificationCodeControl)
    .map(({ index }) => fields.nth(index));
}

/** A click can reveal verification before the agent reads the next form. */
export async function verificationInputMasks(page: Page): Promise<Locator[]> {
  const masks: Locator[] = [];
  const frames = typeof page.frames === "function" ? page.frames() : [];
  for (const frame of frames) {
    try {
      masks.push(...(await frameVerificationMasks(frame)));
    } catch (error) {
      if (frame === page.mainFrame() || !isDetachedFrameError(frame, error))
        throw error;
    }
  }
  return masks;
}
