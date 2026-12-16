import type { Frame, Page, Locator } from "playwright";
import { pressableLabel } from "./pressable-label";
import { readPressability, readFieldValidation } from "./element-state";
import { visiblePageText } from "./visible-page-text";

type Kind = "c" | "a" | "l" | "e";
interface Binding {
  frame: Frame;
  nodeRef: string;
  kind: Kind;
}
interface RefState {
  refs: Map<string, Binding>;
  identities: Map<string, string>;
  /** Highest handle number given out per kind. */
  next?: Map<Kind, number>;
}

/**
 * A handle for an element seen for the first time: its position (`l3`) when
 * no other element holds that, or else the next unused number of its kind
 * (`l138`). Short handles keep every page view, and each change to one,
 * small; a handle is never reused for another element on this page.
 */
function freshHandle(state: RefState, kind: Kind, ordinal: string): string {
  if (!state.refs.has(ordinal)) return ordinal;
  const next = (state.next ??= new Map());
  let number = next.get(kind) ?? 0;
  let handle: string;
  do handle = `${kind}${++number}`;
  while (state.refs.has(handle));
  next.set(kind, number);
  return handle;
}
const bindings = new WeakMap<Page, RefState>();
const compiledSnapshotReaders = new Map<
  string,
  (elements: Element[], arg: unknown) => unknown
>();
const groups = {
  c: "controls",
  a: "actions",
  l: "links",
  e: "clickables",
} as const;
interface Entry {
  index: number;
  ref?: string;
}

/** Self-contained browser script. Only count events on bound nodes, never
 * their data or key values. A replacement node starts with its own count. */
function readControlInteraction(element: Element) {
  const root = element.getRootNode() as Document | ShadowRoot;
  const key = Symbol.for("nestor.controlEdits.v1");
  const host = root as typeof root & { [key]?: WeakMap<Node, number> };
  const edits = (host[key] ??= new WeakMap<Node, number>());
  if (!edits.has(element)) {
    edits.set(element, 0);
    const changed = (event: Event) => {
      if (event.composedPath()[0] === element)
        edits.set(element, (edits.get(element) ?? 0) + 1);
    };
    element.addEventListener("input", changed, true);
    element.addEventListener("change", changed, true);
  }
  // A custom picker may remove its popup on pointerdown, update its chips
  // and never dispatch input. Capture the DOM relationship before that.
  if (!edits.has(root)) {
    edits.set(root, 0);
    const activated = (event: Event) => {
      const path = event.composedPath();
      const direct = path.find(
        (node) => node instanceof Element && edits.has(node),
      );
      const mark = (node: Element) =>
        edits.set(node, (edits.get(node) ?? 0) + 1);
      if (direct instanceof Element) mark(direct);
      for (const owner of root.querySelectorAll(
        "[aria-controls],[aria-owns]",
      )) {
        if (owner === direct || !edits.has(owner)) continue;
        const ids = [
          owner.getAttribute("aria-controls"),
          owner.getAttribute("aria-owns"),
        ]
          .join(" ")
          .split(/\s+/u);
        if (
          ids.some((id) => {
            const popup = id && root.getElementById(id);
            return popup && path.includes(popup);
          })
        )
          mark(owner);
      }
    };
    root.addEventListener("pointerdown", activated, true);
    root.addEventListener("click", activated, true);
  }
  return {
    editRevision: edits.get(element) ?? 0,
    focused: root.activeElement === element,
  };
}

/** Capture the element identity in the same evaluation as its page facts. */
export function controlSnapshot(
  root: Page | Frame,
  locator: Locator,
  selectorsByKind: Partial<Record<Kind, string>>,
) {
  const page = "page" in root ? root.page() : root;
  return {
    async evaluateAll<R, Arg>(
      read: (elements: Element[], arg: Arg) => R,
      arg: Arg,
    ): Promise<R> {
      if (!page.context?.()?.newCDPSession)
        return locator.evaluateAll(
          read as Parameters<Locator["evaluateAll"]>[0],
          arg,
        ) as Promise<R>;
      const frame = "page" in root ? root : root.mainFrame();
      const selectorsJson = JSON.stringify(selectorsByKind);
      const readSource = read.toString();
      const cacheKey = `${selectorsJson}\0${readSource}`;
      let compiled = compiledSnapshotReaders.get(cacheKey);
      if (!compiled) {
        // Both the reader and this wrapper are self-contained browser scripts.
        const source = `(elements,arg)=>{
        const key=Symbol.for('nestor.controlRefs.v1');
        const state=globalThis[key]??={ids:new WeakMap(),roots:new WeakSet(),prefix:'n'+((globalThis.crypto&&typeof globalThis.crypto.randomUUID==='function')?globalThis.crypto.randomUUID():Math.random().toString(36).slice(2)+Date.now().toString(36)),next:0};
        const identify=element=>{
          let ref=state.ids.get(element);
          if(!ref){ref=state.prefix+'-'+state.next++;state.ids.set(element,ref)}
          if(element.getAttribute('data-nestor-control-ref')!==ref)element.setAttribute('data-nestor-control-ref',ref);
          const root=element.getRootNode();
          if(!state.roots.has(root)){
            state.roots.add(root);
            new MutationObserver(records=>{
              for(const record of records)for(const added of record.addedNodes){
                if(!(added instanceof Element))continue;
                const nodes=[added];
                for(const node of nodes){
                  if(node.hasAttribute('data-nestor-control-ref')&&node.getAttribute('data-nestor-control-ref')!==state.ids.get(node))node.removeAttribute('data-nestor-control-ref');
                  nodes.push(...node.children,...(node.shadowRoot?.children??[]));
                }
              }
            }).observe(root,{childList:true,subtree:true});
          }
          return ref;
        };
        const result=(${readSource})(elements,arg);
        for(const [kind,selector] of Object.entries(${selectorsJson})){
          const matched=elements.filter(element=>element.matches(selector));
          const entries=Array.isArray(result)?result:result[${JSON.stringify(groups)}[kind]];
          for(const entry of entries){
            const element=matched[entry.index];
            if(element){
              const interaction=(${readPressability.toString()})(element);
              entry.disabled ||= interaction.disabled || interaction.inert;
              if(kind==='c'){
                Object.assign(entry,(${readFieldValidation.toString()})(element,${visiblePageText.toString()}));
                entry.interaction=(${readControlInteraction.toString()})(element);
              }
              if(kind!=='c')entry.label=(${pressableLabel.toString()}).call(element);
              entry.ref=(entry.ref??kind+entry.index)+':'+identify(element);
              const scope=element.form??element.closest('form,[role="form"],[role="dialog"],dialog');
              if(scope)entry.scopeKey='scope:'+identify(scope);
            }
          }
        }
        return result;
      }`;
        // This source contains only our self-contained DOM reader and fixed
        // selector strings, never page content or model-provided JavaScript.
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        const compile = new Function(`return ${source}`) as () => (
          elements: Element[],
          arg: unknown,
        ) => unknown;
        compiled = compile();
        if (compiledSnapshotReaders.size >= 64) compiledSnapshotReaders.clear();
        compiledSnapshotReaders.set(cacheKey, compiled);
      }
      const result = (await locator.evaluateAll(
        compiled as Parameters<Locator["evaluateAll"]>[0],
        arg,
      )) as R;
      const state: RefState = bindings.get(page) ?? {
        refs: new Map(),
        identities: new Map(),
      };
      bindings.set(page, state);
      for (const kind of Object.keys(selectorsByKind) as Kind[]) {
        const entries = (
          Array.isArray(result)
            ? result
            : (result as Record<string, unknown>)[groups[kind]]
        ) as Entry[];
        for (const entry of entries) {
          const [ordinal, nodeRef] = entry.ref?.split(":") ?? [];
          if (!ordinal || !nodeRef) continue;
          const identity = `${nodeRef}:${kind}`;
          const handle =
            state.identities.get(identity) ?? freshHandle(state, kind, ordinal);
          entry.ref = handle;
          state.refs.set(handle, { frame, nodeRef, kind });
          state.identities.set(identity, handle);
        }
      }
      return result;
    },
  };
}

export function boundControlLocator(
  page: Page,
  ref: string,
  kind: Kind,
): Locator | null {
  const binding = bindings.get(page)?.refs.get(ref);
  return binding && !binding.frame.isDetached() && binding.kind === kind
    ? binding.frame.locator(`[data-nestor-control-ref="${binding.nodeRef}"]`)
    : null;
}
export function controlRefFrame(
  page: Page,
  ref: string | undefined,
): Frame | undefined {
  return ref ? bindings.get(page)?.refs.get(ref)?.frame : undefined;
}
export function hasBoundControlRefs(page: Page): boolean {
  return bindings.has(page);
}

/** Resolve the observed control ref (e.g. `c0`, `f0c1`) for a stamped DOM node ref. */
export function boundControlRefForNode(
  page: Page,
  nodeRef: string | null | undefined,
  kind: Kind = "c",
): string | undefined {
  if (!nodeRef) return undefined;
  return bindings.get(page)?.identities.get(`${nodeRef}:${kind}`);
}

/** Join a linked-text card to the same observed handle used by click. */
export function pageClickReferences(page: Page): Record<string, string> {
  return Object.fromEntries(
    [...(bindings.get(page)?.refs ?? [])]
      .filter(
        ([, binding]) =>
          binding.kind === "e" || binding.kind === "a" || binding.kind === "l",
      )
      .map(([ref, binding]) => [binding.nodeRef, ref]),
  );
}
