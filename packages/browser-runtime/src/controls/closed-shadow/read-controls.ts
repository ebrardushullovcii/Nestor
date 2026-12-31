import type { RawApplyClickable } from "@nestor/contracts";
import type { CDPSession, Frame, Page } from "playwright";
import {
  isDetachedFrameError,
  isVisibleFrame,
  visiblePageText,
} from "../../page/visible-page-text";
import { pressableLabel } from "../../page/pressable-label";
import {
  readPressability,
  readFieldValidation,
} from "../../page/element-state";
import {
  type DomNode,
  type Target,
  targets,
  cachedCdpSessions,
  refs,
  getReusableCdpSession,
  dropReusableCdpSession,
  inNode,
} from "./cdp-targets";

const DESCRIBE_CLOSED_CANDIDATE_FN = `function(selector) {
  const control = (${describe.toString()}).call(this, selector);
  if (!control) return null;
  control.label = (${pressableLabel.toString()}).call(this);
  const interaction = (${readPressability.toString()})(this);
  control.disabled ||= interaction.disabled || interaction.inert;
  const validation = (${readFieldValidation.toString()})(this, ${visiblePageText.toString()});
  return { control, validation };
}`;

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
          const ref = previousByNode.get(node) ?? `s${refs.next++}`;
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
