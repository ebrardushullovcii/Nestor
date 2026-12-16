import type { ApplyWriteResult, RawApplyClickable } from "@nestor/contracts";
import type { CDPSession, Frame, Page } from "playwright";
import {
  isDetachedFrameError,
  isVisibleFrame,
  visiblePageText,
} from "./visible-page-text";
import { pressableLabel } from "./pressable-label";
import { readPressability, readFieldValidation } from "./element-state";
interface DomNode {
  nodeId?: number;
  nodeType: number;
  backendNodeId: number;
  shadowRootType?: string;
  children?: DomNode[];
  shadowRoots?: DomNode[];
  contentDocument?: DomNode;
}

interface Target {
  frame: Frame;
  node: number;
  document: number;
}
const targets = new WeakMap<Page, Map<string, Target>>();
const cachedCdpSessions = new WeakMap<Page | Frame, Promise<CDPSession>>();
let nextRef = 0;

const DESCRIBE_CLOSED_CANDIDATE_FN = `function(selector) {
  const control = (${describe.toString()}).call(this, selector);
  if (!control) return null;
  control.label = (${pressableLabel.toString()}).call(this);
  const interaction = (${readPressability.toString()})(this);
  control.disabled ||= interaction.disabled || interaction.inert;
  const validation = (${readFieldValidation.toString()})(this, ${visiblePageText.toString()});
  return { control, validation };
}`;

function getReusableCdpSession(
  page: Page,
  frame: Frame,
): Promise<CDPSession> {
  const target: Page | Frame = frame === page.mainFrame() ? page : frame;
  const existing = cachedCdpSessions.get(target);
  if (existing) return existing;
  const pending = page
    .context()
    .newCDPSession(target)
    .then((session) => {
      const clear = () => {
        if (cachedCdpSessions.get(target) === pending)
          cachedCdpSessions.delete(target);
      };
      session.once?.("close", clear);
      if (target === page) page.once?.("close", clear);
      return session;
    });
  void pending.catch(() => {
    if (cachedCdpSessions.get(target) === pending)
      cachedCdpSessions.delete(target);
  });
  cachedCdpSessions.set(target, pending);
  return pending;
}

function dropReusableCdpSession(
  page: Page,
  frame: Frame,
  session?: CDPSession,
): void {
  const target: Page | Frame = frame === page.mainFrame() ? page : frame;
  cachedCdpSessions.delete(target);
  void session?.detach?.().catch(() => undefined);
}

// Serialized into the node's own document. No page values, hidden fields or
// tokens are read: this is the same clickable surface as the ordinary DOM read.
function describe(
  this: Element,
  selector: string,
): Omit<RawApplyClickable, "index" | "ref"> | null {
  if (!this.isConnected || !this.matches(selector)) return null;
  const rect = this.getBoundingClientRect();
  const style = getComputedStyle(this);
  const labelled = (this.getAttribute("aria-labelledby") ?? "")
    .split(/\s+/u)
    .filter(Boolean)
    .map(
      (id) =>
        (this.getRootNode() as Document | ShadowRoot).querySelector(
          `#${CSS.escape(id)}`,
        )?.textContent ?? "",
    )
    .join(" ");
  const input = this as HTMLInputElement;
  const label =
    this.getAttribute("aria-label") ||
    labelled.trim() ||
    Array.from(input.labels ?? [])
      .map((item) => item.textContent)
      .join(" ")
      .trim() ||
    (this instanceof HTMLElement ? this.innerText : this.textContent)?.trim() ||
    this.getAttribute("title") ||
    this.getAttribute("alt") ||
    "";
  return {
    ...(window !== window.top
      ? { frame: { origin: location.origin, pathname: location.pathname } }
      : {}),
    label: label.replace(/\s+/gu, " ").trim(),
    role:
      this.getAttribute("role") ||
      (input.type === "checkbox"
        ? "checkbox"
        : input.type === "radio"
          ? "radio"
          : ""),
    tagName: this.localName,
    visible:
      rect.width > 0 &&
      rect.height > 0 &&
      style.visibility !== "hidden" &&
      style.display !== "none",
    disabled:
      this.matches(":disabled") ||
      this.closest("[aria-disabled='true']") !== null,
    topOffset: rect.top + scrollY,
  };
}

async function inNode<T>(
  session: CDPSession,
  node: number,
  fn: string,
  args: unknown[] = [],
): Promise<T> {
  const { object } = await session.send("DOM.resolveNode", {
    backendNodeId: node,
  });
  if (!object.objectId) throw new Error("Stale control; observe again.");
  try {
    const result = await session.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: fn,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
    });
    if (result.exceptionDetails)
      throw new Error("Stale control; observe again.");
    return result.result.value as T;
  } finally {
    await session
      .send("Runtime.releaseObject", { objectId: object.objectId })
      .catch(() => undefined);
  }
}

/** CDP can read closed roots without changing attachShadow or the site's DOM. */
export async function readClosedShadowControls(
  page: Page,
  selector: string,
): Promise<{
  clickables: RawApplyClickable[];
  bodyText: string;
  validationErrors: string[];
}> {
  // Test doubles and non-Chromium runtimes have no CDP surface.
  if (!page.context?.()?.newCDPSession)
    return { clickables: [], bodyText: "", validationErrors: [] };
  const previous = targets.get(page) ?? new Map<string, Target>();
  const current = new Map(previous);
  const controls: RawApplyClickable[] = [];
  const text: string[] = [];
  const validationErrors: string[] = [];
  for (const frame of page.frames()) {
    // An ad frame that detaches mid-read is gone, not a failed page read.
    const frameStart = {
      controls: controls.length,
      text: text.length,
      validationErrors: validationErrors.length,
      refs: new Map(current),
    };
    try {
      await readFrame(frame);
    } catch (error) {
      if (frame === page.mainFrame() || !isDetachedFrameError(frame, error))
        throw error;
      controls.length = frameStart.controls;
      text.length = frameStart.text;
      validationErrors.length = frameStart.validationErrors;
      current.clear();
      for (const [ref, target] of frameStart.refs) current.set(ref, target);
    }
  }
  targets.set(page, current);
  return {
    clickables: controls,
    bodyText: text.join("\n\n"),
    validationErrors,
  };

  async function readFrame(frame: Frame): Promise<void> {
    if (!(await isVisibleFrame(frame))) return;
    const readWithSession = async (session: CDPSession): Promise<void> => {
      try {
        const { root } = await session.send("DOM.getDocument", {
          depth: -1,
          pierce: true,
        });
        const candidates: number[] = [];
        const candidateOrder = new Map<number, number>();
        const nodeIdToBackend = new Map<number, number>();
        const closedRoots: number[] = [];
        const queryRootIds: number[] = [];
        const visit = (node: DomNode, closed: boolean) => {
          if (node.shadowRootType === "user-agent") return;
          if (node.shadowRootType === "closed")
            closedRoots.push(node.backendNodeId);
          closed ||= node.shadowRootType === "closed";
          if (closed && typeof node.nodeId === "number") {
            nodeIdToBackend.set(node.nodeId, node.backendNodeId);
            if (
              node.shadowRootType === "closed" ||
              node.shadowRootType === "open"
            ) {
              queryRootIds.push(node.nodeId);
            }
          }
          if (closed && node.nodeType === 1) {
            candidateOrder.set(node.backendNodeId, candidates.length);
            candidates.push(node.backendNodeId);
          }
          for (const child of node.children ?? []) visit(child, closed);
          for (const shadow of node.shadowRoots ?? []) visit(shadow, closed);
          // Child document controls are read in that document, irrespective of
          // whether the iframe's owner happens to be in a closed root.
          if (node.contentDocument) visit(node.contentDocument, false);
        };
        visit(root, false);
        if (closedRoots.length === 0 && candidates.length === 0) return;

        // Narrow closed-shadow candidates to elements matching `selector` via
        // CDP DOM.querySelectorAll (one call per closed/nested shadow root
        // instead of three CDP calls per non-matching layout element).
        let matchedCandidates = candidates;
        if (queryRootIds.length > 0 && candidates.length > 0) {
          try {
            const queried = await Promise.all(
              queryRootIds.map((nodeId) =>
                session.send("DOM.querySelectorAll", { nodeId, selector }),
              ),
            );
            const matchedSet = new Set<number>();
            for (const { nodeIds } of queried) {
              for (const nodeId of nodeIds) {
                const backendId = nodeIdToBackend.get(nodeId);
                if (backendId !== undefined) matchedSet.add(backendId);
              }
            }
            matchedCandidates = [...matchedSet].sort(
              (a, b) =>
                (candidateOrder.get(a) ?? 0) - (candidateOrder.get(b) ?? 0),
            );
          } catch {
            matchedCandidates = candidates;
          }
        }

        const [visibleTexts, inspectedList] = await Promise.all([
          Promise.all(
            closedRoots.map((shadow) =>
              inNode<string>(
                session,
                shadow,
                `function() { return (${visiblePageText.toString()})(this); }`,
              ),
            ),
          ),
          Promise.all(
            matchedCandidates.map(async (node) => ({
              node,
              inspected: await inNode<{
                control: Omit<RawApplyClickable, "index" | "ref">;
                validation: ReturnType<typeof readFieldValidation>;
              } | null>(session, node, DESCRIBE_CLOSED_CANDIDATE_FN, [
                selector,
              ]),
            })),
          ),
        ]);
        for (const visible of visibleTexts) {
          if (visible) text.push(visible);
        }
        const previousByNode = new Map<number, string>();
        for (const [ref, target] of previous) {
          if (
            target.frame === frame &&
            target.document === root.backendNodeId &&
            !previousByNode.has(target.node)
          ) {
            previousByNode.set(target.node, ref);
          }
        }
        for (const { node, inspected } of inspectedList) {
          if (!inspected) continue;
          const { control, validation } = inspected;
          const ref = previousByNode.get(node) ?? `s${nextRef++}`;
          if (validation.invalid)
            validationErrors.push(
              `${ref} ${control.label}: ${validation.validationMessage || "The page marks this control invalid."}`,
            );
          current.set(ref, { frame, node, document: root.backendNodeId });
          controls.push({
            ...control,
            ref,
            index: controls.length,
          });
        }
      } finally {
        // Release Chromium's InspectorDOMAgent node tracking so subsequent DOM
        // edits do not stream DOM.* mutation events over the debugger bridge.
        await session.send("DOM.disable").catch(() => undefined);
      }
    };
    const target: Page | Frame = frame === page.mainFrame() ? page : frame;
    const hadCached = cachedCdpSessions.has(target);
    let session: CDPSession;
    try {
      session = await getReusableCdpSession(page, frame);
    } catch (error) {
      // In-process frames are included by their parent target's DOM tree.
      if (String(error).includes("part of the parent frame's session")) return;
      throw error;
    }
    try {
      await readWithSession(session);
    } catch (error) {
      dropReusableCdpSession(page, frame, session);
      if (!hadCached || frame.isDetached() || page.isClosed()) throw error;
      let fresh: CDPSession;
      try {
        fresh = await getReusableCdpSession(page, frame);
      } catch (retryError) {
        if (String(retryError).includes("part of the parent frame's session"))
          return;
        throw retryError;
      }
      try {
        await readWithSession(fresh);
      } catch (retryError) {
        dropReusableCdpSession(page, frame, fresh);
        throw retryError;
      }
    }
  }
}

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
