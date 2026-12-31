import { pickLookupList, type ListsBefore } from "../listbox-relation";
import { compiledResolveBoundList } from "./bound-list";

 

export interface ListProbeArg {
  markAttr: string;
  rowSelector: string;
  loadingSource: string;
  resolve: boolean;
  listSelector: string | null;
  before: ListsBefore | null;
  freshOnly: boolean;
  allowChanged: boolean;
  readState: boolean;
  blur: boolean;
  frame: boolean;
  waitMs: number;
  minWakeMs: number;
}

export interface ListProbeRaw<Raw> {
  blurred: boolean;
  ariaExpanded: string | null;
  ariaBusy: string | null;
  inputValue: string;
  selector: string | null;
  mark: string | null;
  raw: Raw | null;
}

/**
 * One page evaluation that resolves the control's bound list (the same
 * resolution and pick as resolveBoundListCombined + pickLookupList), reads
 * that list's rows (the same reader as readList), and can first blur, draw a
 * frame or wait for the DOM to stay still. Fixed in-package code only.
 */
export function compileListProbe<Raw>(
  readRaw: (
    element: Element,
    input: { loadingSource: string; rowSelector: string },
  ) => Raw,
): (element: Element, arg: ListProbeArg) => Promise<ListProbeRaw<Raw>> {
  /* eslint-disable @typescript-eslint/no-implied-eval -- fixed in-package DOM readers, never page or model code */
  return (
    new Function(
      `return async (element, arg) => {
    const resolveBound = (${compiledResolveBoundList.toString()});
    const pick = (${pickLookupList.toString()});
    const readRaw = (${readRaw.toString()});
    let blurred = false;
    if (arg.blur) {
      const root = element.getRootNode();
      const active = root && "activeElement" in root ? root.activeElement : null;
      if (active instanceof HTMLElement && element.contains(active)) {
        active.blur();
        blurred = true;
      }
    }
    if (arg.frame) {
      await new Promise((resolve) => {
        let settled = false;
        let rafId = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(fallback);
          if (rafId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
          resolve();
        };
        const fallback = setTimeout(finish, 32);
        if (!document.hidden && typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(() => setTimeout(finish, 0));
        } else {
          setTimeout(finish, 0);
        }
      });
    }
    const deepQuery = (selector) => {
      const out = [];
      const roots = [document];
      for (let i = 0; i < roots.length; i++) {
        for (const node of roots[i].querySelectorAll("*")) {
          if (node.matches(selector)) out.push(node);
          if (node.shadowRoot) roots.push(node.shadowRoot);
        }
      }
      return out;
    };
    const target = (selector) => {
      if (!selector) return null;
      const found = deepQuery(selector);
      return found.length === 1 && found[0].isConnected ? found[0] : null;
    };
    const locate = () => {
      if (!arg.resolve) {
        return {
          ariaExpanded: element.getAttribute("aria-expanded"),
          ariaBusy: element.getAttribute("aria-busy"),
          inputValue:
            element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
              ? element.value
              : (element.textContent ?? ""),
          selector: arg.listSelector,
          mark: null,
        };
      }
      const r = resolveBound(element, {
        markAttr: arg.markAttr,
        rowSelector: arg.rowSelector,
        includeStructuredFallback: true,
      });
      let selector = null;
      let mark = null;
      if (r.id) {
        selector = '[id="' + r.id.replace(/["\\\\]/gu, "\\\\$&") + '"]';
        mark = r.mark;
      } else {
        const picked = pick(r.facts, arg.before, arg.freshOnly, arg.allowChanged);
        const chosen = picked ?? r.structuredMark;
        if (chosen) {
          selector = "[" + arg.markAttr + '="' + chosen + '"]';
          mark = chosen;
        }
      }
      return {
        ariaExpanded: r.ariaExpanded,
        ariaBusy: r.ariaBusy,
        inputValue: r.inputValue,
        selector,
        mark,
      };
    };
    if (arg.waitMs > 0) {
      const first = locate();
      const list = target(first.selector);
      await new Promise((resolve) => {
        const started = performance.now();
        let done = false;
        let timer = null;
        let observer = null;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          observer?.disconnect();
          resolve();
        };
        timer = setTimeout(finish, arg.waitMs);
        // Our own marks are not the page changing.
        const relevant = (record) =>
          !(record.type === "attributes" && (record.attributeName ?? "").startsWith("data-nestor-"));
        observer = new MutationObserver((records) => {
          if (done || !records.some(relevant)) return;
          const elapsed = performance.now() - started;
          clearTimeout(timer);
          timer = setTimeout(
            finish,
            Math.max(0, Math.min(arg.minWakeMs - elapsed, arg.waitMs - elapsed)),
          );
        });
        const options = { subtree: true, childList: true, attributes: true, characterData: true };
        const watched = new Set([document]);
        const ownRoot = element.getRootNode();
        if (ownRoot instanceof ShadowRoot) watched.add(ownRoot);
        if (list) {
          watched.add(list);
          const listRoot = list.getRootNode();
          if (listRoot instanceof ShadowRoot) watched.add(listRoot);
          if (list.shadowRoot) watched.add(list.shadowRoot);
        }
        for (const node of watched) observer.observe(node, options);
      });
    }
    const at = locate();
    let raw = null;
    if (arg.readState) {
      const list = target(at.selector);
      if (list) {
        try {
          raw = readRaw(list, { loadingSource: arg.loadingSource, rowSelector: arg.rowSelector });
        } catch {
          raw = null;
        }
      }
    }
    return { blurred, ...at, raw };
  }`,
    ) as () => (
      element: Element,
      arg: ListProbeArg,
    ) => Promise<ListProbeRaw<Raw>>
  )();
  /* eslint-enable @typescript-eslint/no-implied-eval */
}
