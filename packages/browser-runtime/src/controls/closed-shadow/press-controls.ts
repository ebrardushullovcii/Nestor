import type { ApplyWriteResult } from "@nestor/contracts";
import type { Page } from "playwright";
import { readPressability } from "../../page/element-state";
import { targets, inNode } from "./cdp-targets";

/** Click through Chromium's input router, including out-of-process frames. */
export async function clickClosedShadowControl(
  page: Page,
  ref: string,
  options?: { rejectSubmitOrRemoval?: boolean },
): Promise<ApplyWriteResult> {
  const target = targets.get(page)?.get(ref);
  if (!target || target.frame.isDetached())
    return { ok: false, error: "Stale control; observe again." };
  const session = await page
    .context()
    .newCDPSession(target.frame === page.mainFrame() ? page : target.frame);
  try {
    const { root } = await session.send("DOM.getDocument", { depth: 0 });
    if (root.backendNodeId !== target.document)
      return { ok: false, error: "Stale control; observe again." };
    const interaction = await inNode<ReturnType<typeof readPressability>>(
      session,
      target.node,
      `function(){return (${readPressability.toString()})(this);}`,
    );
    if (interaction.disabled)
      return { ok: false, error: "The control is disabled." };
    if (interaction.inert) return { ok: false, error: "The control is inert." };
    const state = await inNode<{
      connected: boolean;
      disabled: boolean;
      toggle: boolean;
      rtl: boolean;
      forbiddenUploadTrigger: boolean;
    }>(
      session,
      target.node,
      `function(checkUploadTrigger) {
        let forbiddenUploadTrigger = false;
        if (checkUploadTrigger) {
          const isNativeSubmitOrReset =
            (this instanceof HTMLInputElement && (this.type === "submit" || this.type === "image" || this.type === "reset")) ||
            (this instanceof HTMLButtonElement && (this.type === "reset" || this.getAttribute("type")?.toLowerCase() === "submit" || (this.type === "submit" && Boolean(this.form)) || this.hasAttribute("formaction")));
          const rawLabel = [
            this.getAttribute("aria-label") ?? "",
            this.getAttribute("title") ?? "",
            this instanceof HTMLInputElement ? this.value : "",
            this.textContent ?? "",
          ].join(" ").replace(/\\s+/gu, " ").trim();
          const hasUploadTerms = /\\b(?:choose|select|browse|attach|upload|drop|file|resume|cv|datei|hochladen|fichier|télécharger|importer|archivo|subir|adjuntar|arquivo|carregar|anexar|carica|allega|bestand|plik|prześlij)\\b/iu.test(rawLabel);
          const isRemoval = /\\b(?:remove|delete|clear|cancel)\\b|^[\\s×✕✖x]*$/iu.test(rawLabel);
          const isSendLabel =
            /^\\s*(?:submit|send|apply)(?:\\s+(?:application|now|my\\s+application|form))?\\s*$/iu.test(rawLabel) ||
            (!hasUploadTerms && /\\b(?:submit(?:\\s+my)?(?:\\s+application)?|send\\s+application|apply\\s+now|complete\\s+application|finish\\s+application)\\b/iu.test(rawLabel));
          forbiddenUploadTrigger = isNativeSubmitOrReset || isRemoval || isSendLabel;
        }
        return {
          connected: this.isConnected && this.ownerDocument.defaultView?.document === this.ownerDocument,
          disabled: this.matches(':disabled') || !!this.closest('[aria-disabled="true"]'),
          toggle: this.matches('input[type="checkbox"],input[type="radio"],[role="checkbox"],[role="radio"]'),
          rtl: getComputedStyle(this).direction === 'rtl',
          forbiddenUploadTrigger,
        };
      }`,
      [Boolean(options?.rejectSubmitOrRemoval)],
    );
    if (!state.connected)
      return { ok: false, error: "Stale control; observe again." };
    if (state.disabled) return { ok: false, error: "The control is disabled." };
    if (state.forbiddenUploadTrigger)
      return {
        ok: false,
        error: "This control cannot be pressed as a file chooser.",
      };
    await session.send("DOM.scrollIntoViewIfNeeded", {
      backendNodeId: target.node,
    });
    const { quads } = await session.send("DOM.getContentQuads", {
      backendNodeId: target.node,
    });
    const quad = quads[0];
    if (!quad) return { ok: false, error: "The control is not visible." };
    // A checkbox's input can cover its whole label while its square occupies
    // only the inline-start edge. Aim at that square, as a person would.
    const width = Math.hypot(quad[2]! - quad[0]!, quad[3]! - quad[1]!);
    const height = Math.hypot(quad[6]! - quad[0]!, quad[7]! - quad[1]!);
    const inset = state.toggle && width > height ? height / (2 * width) : 0.5;
    const fraction = state.rtl ? 1 - inset : inset;
    const x =
      quad[0]! + (quad[2]! - quad[0]!) * fraction + (quad[6]! - quad[0]!) / 2;
    const y =
      quad[1]! + (quad[3]! - quad[1]!) * fraction + (quad[7]! - quad[1]!) / 2;
    // Use this target's viewport and input router. Main-page coordinates
    // depend on compositor hit-test data that a hidden OOPIF may not publish.
    await session.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
    });
    await session.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await session.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    const controlState = await inNode<
      NonNullable<ApplyWriteResult["controlState"]>
    >(
      session,
      target.node,
      `function(){return {present:this.isConnected,...(this.matches('input[type="checkbox"],input[type="radio"]')?{checked:this.checked,value:this.value}:this.hasAttribute('aria-checked')?{checked:this.getAttribute('aria-checked')==='true'}:{}),...(this.hasAttribute('aria-selected')?{selected:this.getAttribute('aria-selected')==='true'}:{})}}`,
    );
    return { ok: true, observedValue: "clicked", controlState };
  } catch (error) {
    return {
      ok: false,
      error: `The control could not be clicked: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    await session.detach().catch(() => undefined);
  }
}

/** The same observed checkbox can be addressed by either click or set_checkbox. */
export async function setClosedShadowToggle(
  page: Page,
  ref: string,
  checked: boolean,
): Promise<ApplyWriteResult> {
  const target = targets.get(page)?.get(ref);
  if (!target || target.frame.isDetached())
    return { ok: false, error: "Stale control; observe again." };
  const session = await page
    .context()
    .newCDPSession(target.frame === page.mainFrame() ? page : target.frame);
  try {
    const { root } = await session.send("DOM.getDocument", { depth: 0 });
    if (root.backendNodeId !== target.document)
      return { ok: false, error: "Stale control; observe again." };
    const state = await inNode<{
      connected: boolean;
      toggle: boolean;
      checked: boolean;
    }>(
      session,
      target.node,
      `function(){return {connected:this.isConnected && this.ownerDocument.defaultView?.document === this.ownerDocument,toggle:this.matches('input[type="checkbox"],input[type="radio"],[role="checkbox"],[role="radio"]'),checked:typeof this.checked==='boolean'?this.checked:this.getAttribute('aria-checked')==='true'}}`,
    );
    if (!state.connected)
      return { ok: false, error: "Stale control; observe again." };
    if (!state.toggle)
      return { ok: false, error: "That element is not a checkbox or radio." };
    if (state.checked === checked)
      return {
        ok: true,
        observedValue: checked ? "checked" : "not checked",
        controlState: { present: true, checked: state.checked },
      };
    return await clickClosedShadowControl(page, ref);
  } catch (error) {
    return {
      ok: false,
      error: `The checkbox could not be set: ${error instanceof Error ? error.message : String(error)}`,
    };
  } finally {
    await session.detach().catch(() => undefined);
  }
}
