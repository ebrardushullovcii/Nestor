/**
 * How each list drawn on a page relates to one field. A field's lookup list
 * is the one it names, or the one that floats open beside it; a list sitting
 * in the page flow inside the field's own box is what the field holds (the
 * chosen-item pills of a Workday prompt), and one inside another field's box
 * belongs to that field. Reaching for "the nearest listbox" read Workday's
 * pills, and another field's pill, as the options a search offered.
 */

export type ListboxRelation =
  /** The field names it: aria-controls, aria-owns or aria-activedescendant. */
  | "owned"
  /** It floats over the page: positioned, a popover or an open dialog. */
  | "popup"
  /** In the page flow inside this field's own box: what the field holds. */
  | "own"
  /** In the page flow inside another field's box. */
  | "other";

export interface ListboxFacts {
  /** The value of the mark attribute this read put on the list. */
  mark: string;
  relation: ListboxRelation;
  /** Its rows and text, so a later read can tell whether it changed. */
  signature: string;
  /** Depth of the box it shares with the field; deeper is nearer. */
  depth: number;
  /** Drawn just above or below the field, overlapping it sideways. */
  adjacent: boolean;
  /** The visible text of each drawn row. */
  items: string[];
}

import { APPLY_LISTBOX_TRIGGER_SELECTOR } from "@nestor/contracts";

type ListboxReader = (control: Element, mark: string) => ListboxFacts[];

/**
 * Self-contained: serialized into the page. Hoists per-frame DOM discovery
 * (roots, visible listboxes, aria-controls/aria-owns ownership map, list rects,
 * rows, signatures, and ancestor floating/field caches) once per pass so
 * reading N controls is O(DOM_SIZE + N * L) instead of O(N * DOM_SIZE).
 */
export function createListboxReader(
  initialElements: readonly Element[],
  listboxTriggerSelector: string,
): ListboxReader {
  interface CachedList {
    element: Element;
    root: Document | ShadowRoot;
    items: string[];
    heldItems: string[];
    signature: string;
    rect: DOMRect;
    labelledBy: Set<string>;
    externalFieldByAncestor: Map<Element, boolean>;
  }

  const cleanHeldRowText = (row: Element): string => {
    const clone = row.cloneNode(true) as Element;
    for (const noise of clone.querySelectorAll(
      "button, [role='button'], svg, [aria-hidden='true'], [aria-label*='remove' i], [aria-label*='clear' i], [aria-label*='delete' i], [class*='remove' i], [class*='clear' i], [class*='delete' i], [class*='close' i], script, style, noscript, template",
    )) {
      noise.remove();
    }
    const raw =
      (clone.textContent ?? "").replace(/\s+/gu, " ").trim() ||
      (row as HTMLElement).innerText?.replace(/\s+/gu, " ").trim() ||
      row.getAttribute("aria-label")?.trim() ||
      "";
    return raw
      .replace(/,?\s*press\s+delete\s+to\s+clear\s+value\.?/giu, "")
      .replace(/^\s*[×✕✖✗✘]\s*/u, "")
      .replace(/\s*[×✕✖✗✘]\s*$/u, "")
      .replace(/\s+/gu, " ")
      .trim();
  };

  const parentOf = (node: Element): Element | null => {
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  const shown = (node: Element) =>
    node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility !== "hidden";
  // Fields a person types into or picks from; a list's own rows may hold
  // checkboxes, and only listbox buttons are fields.
  const field = `input:not([type='hidden']):not([type='button']):not([type='submit']):not([type='reset']):not([type='image']):not([type='checkbox']):not([type='radio']):not([type='file']), select, textarea, [role='combobox'], [role='textbox'], [role='spinbutton'], [contenteditable='true'], ${listboxTriggerSelector}`;

  const roots: Array<Document | ShadowRoot> = [];
  const rootSet = new Set<Document | ShadowRoot>();
  const listSet = new Set<Element>();
  const listEntries: CachedList[] = [];
  const ownersByRootAndId = new Map<
    Document | ShadowRoot,
    Map<string, Set<Element>>
  >();
  let ownersScannedUpTo = 0;
  const floatingCache = new Map<Element, boolean>();
  const depthCache = new Map<Element, number>();
  let initialized = false;

  const isFloatingNode = (node: Element): boolean => {
    const cached = floatingCache.get(node);
    if (cached !== undefined) return cached;
    let floating = false;
    const position = getComputedStyle(node).position;
    if (position === "fixed" || position === "absolute") floating = true;
    if (node instanceof HTMLDialogElement && node.open) floating = true;
    if (!floating) {
      try {
        if (node.matches(":popover-open")) floating = true;
      } catch {
        // A browser without popovers has none open.
      }
    }
    floatingCache.set(node, floating);
    return floating;
  };

  const depthOf = (node: Element | null): number => {
    if (!node) return 0;
    const cached = depthCache.get(node);
    if (cached !== undefined) return cached;
    const depth = 1 + depthOf(parentOf(node));
    depthCache.set(node, depth);
    return depth;
  };

  const hasExternalField = (entry: CachedList, ancestor: Element): boolean => {
    const cached = entry.externalFieldByAncestor.get(ancestor);
    if (cached !== undefined) return cached;
    let found = false;
    for (const node of ancestor.querySelectorAll(field)) {
      if (!entry.element.contains(node)) {
        found = true;
        break;
      }
    }
    entry.externalFieldByAncestor.set(ancestor, found);
    return found;
  };

  const scanRoot = (root: Document | ShadowRoot): void => {
    if (rootSet.has(root)) return;
    const queue: Array<Document | ShadowRoot> = [root];
    rootSet.add(root);
    roots.push(root);
    for (let index = 0; index < queue.length; index++) {
      const current = queue[index]!;
      for (const node of current.querySelectorAll("*")) {
        if (node.shadowRoot && !rootSet.has(node.shadowRoot)) {
          rootSet.add(node.shadowRoot);
          roots.push(node.shadowRoot);
          queue.push(node.shadowRoot);
        }
      }
    }
    for (const current of queue) {
      if (!current.querySelector("[role='listbox'], [role='option']")) continue;
      const candidates: Element[] = [
        ...current.querySelectorAll("[role='listbox']"),
        ...[...current.querySelectorAll("[role='option']")].flatMap((row) => {
          const parent = row.parentElement;
          return parent &&
            !parent.matches("body, html") &&
            !row.closest("[role='listbox']")
            ? [parent]
            : [];
        }),
      ];
      for (const list of candidates) {
        if (listSet.has(list)) continue;
        listSet.add(list);
        if (!shown(list)) continue;
        const rows = [...list.querySelectorAll("[role='option']")].filter(
          shown,
        );
        const items = rows
          .map(
            (row) =>
              (row as HTMLElement).innerText?.replace(/\s+/gu, " ").trim() ||
              row.getAttribute("aria-label")?.trim() ||
              "",
          )
          .filter(Boolean);
        const heldItems = rows.map(cleanHeldRowText).filter(Boolean);
        listEntries.push({
          element: list,
          root: current,
          items,
          heldItems,
          signature: `${rows.length}|${(list.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 4_000)}`,
          rect: list.getBoundingClientRect(),
          labelledBy: new Set(
            (list.getAttribute("aria-labelledby") ?? "")
              .split(/\s+/u)
              .filter(Boolean),
          ),
          externalFieldByAncestor: new Map(),
        });
      }
    }
  };

  const ensureOwners = (): void => {
    while (ownersScannedUpTo < roots.length) {
      const current = roots[ownersScannedUpTo++]!;
      let byId = ownersByRootAndId.get(current);
      if (!byId) {
        byId = new Map<string, Set<Element>>();
        ownersByRootAndId.set(current, byId);
      }
      for (const owner of current.querySelectorAll(
        "[aria-controls], [aria-owns]",
      )) {
        for (const name of ["aria-controls", "aria-owns"] as const) {
          const raw = owner.getAttribute(name);
          if (!raw) continue;
          for (const id of raw.split(/\s+/u)) {
            if (!id) continue;
            let owners = byId.get(id);
            if (!owners) {
              owners = new Set<Element>();
              byId.set(id, owners);
            }
            owners.add(owner);
          }
        }
      }
    }
  };

  return (control: Element, mark: string): ListboxFacts[] => {
    if (!initialized) {
      initialized = true;
      scanRoot(document);
      for (const element of initialElements) {
        const ownRoot = element.getRootNode();
        if (ownRoot instanceof ShadowRoot) scanRoot(ownRoot);
      }
    }
    const own = control.getRootNode();
    if (own instanceof ShadowRoot && !rootSet.has(own)) {
      scanRoot(own);
    }
    if (listEntries.length === 0) return [];
    ensureOwners();

    const chain = new Set<Element>();
    for (let at: Element | null = control; at; at = parentOf(at)) chain.add(at);
    const named = new Set(
      [
        ...(control.getAttribute("aria-controls") ?? "").split(/\s+/u),
        ...(control.getAttribute("aria-owns") ?? "").split(/\s+/u),
      ].filter(Boolean),
    );
    const activeId = control.getAttribute("aria-activedescendant");
    const opensList =
      control.matches(listboxTriggerSelector) ||
      control.matches(
        "[role='combobox']:not(input, textarea, [contenteditable='true'])",
      );
    const active = activeId
      ? ((own as Document | ShadowRoot).getElementById?.(activeId) ??
        document.getElementById(activeId))
      : null;
    const box = control.getBoundingClientRect();

    const orderedEntries =
      own instanceof ShadowRoot
        ? [
            ...listEntries.filter((entry) => entry.root === own),
            ...listEntries.filter((entry) => entry.root !== own),
          ]
        : listEntries;
    const ownNamedLocalIds = new Set<string>();
    if (own instanceof ShadowRoot && named.size > 0) {
      for (const id of named) {
        if (own.getElementById(id)) ownNamedLocalIds.add(id);
      }
    }
    const ownHasLabelledMatch =
      opensList &&
      Boolean(control.id) &&
      (orderedEntries.some(
        (entry) => entry.root === own && entry.labelledBy.has(control.id),
      ) ||
        (own instanceof ShadowRoot &&
          (() => {
            const escaped =
              typeof CSS !== "undefined" && typeof CSS.escape === "function"
                ? CSS.escape(control.id)
                : control.id.replace(/["\\]/gu, "\\$&");
            try {
              return (
                own.querySelector(`[aria-labelledby~="${escaped}"]`) !== null
              );
            } catch {
              return false;
            }
          })()));

    const facts: ListboxFacts[] = [];
    for (const entry of orderedEntries) {
      const list = entry.element;
      if (list === control || list.contains(control)) continue;
      let markValue = mark ? (list.getAttribute(mark) ?? "") : "";
      if (mark && !markValue) {
        markValue = Math.random().toString(36).slice(2);
        list.setAttribute(mark, markValue);
      }
      let floating = false;
      let at: Element | null = list;
      for (; at && !chain.has(at); at = parentOf(at)) {
        if (isFloatingNode(at)) floating = true;
      }
      const depth = depthOf(at);
      let relation: ListboxRelation = floating ? "popup" : "other";
      const sameRoot = entry.root === own;
      const rootOwners = list.id
        ? ownersByRootAndId.get(entry.root)?.get(list.id)
        : undefined;
      const ownedByOther = Boolean(
        rootOwners &&
        (rootOwners.size > 1 ||
          (rootOwners.size === 1 && !rootOwners.has(control))),
      );
      const shadowedCrossRoot =
        !sameRoot &&
        (Boolean(list.id && ownNamedLocalIds.has(list.id)) ||
          (ownHasLabelledMatch &&
            Boolean(control.id) &&
            entry.labelledBy.has(control.id)));
      const matchesNamed =
        Boolean(list.id && named.has(list.id)) &&
        (sameRoot ||
          (!ownNamedLocalIds.has(list.id) && entry.root === document));
      const matchesLabelled =
        opensList &&
        Boolean(control.id) &&
        entry.labelledBy.has(control.id) &&
        (sameRoot || (!ownHasLabelledMatch && entry.root === document));
      if (
        matchesNamed ||
        matchesLabelled ||
        (active !== null && list.contains(active))
      )
        relation = "owned";
      else if (ownedByOther || shadowedCrossRoot) relation = "other";
      else if (!floating)
        for (let up = parentOf(list); up; up = parentOf(up)) {
          if (chain.has(up)) {
            // A field's own held-item box is a wrapper around the control, not
            // document.body/html beside an explicitly aria-controls/owns listbox.
            if (!opensList && named.size > 0 && up.matches("body, html")) break;
            // A listbox button exposes choices, whereas an input may sit
            // beside a separate, always-visible list of its selected items.
            relation = opensList ? "popup" : "own";
            break;
          }
          if (hasExternalField(entry, up)) break;
        }
      const rect = entry.rect;
      const gap = Math.max(rect.top - box.bottom, box.top - rect.bottom, 0);
      const across =
        Math.min(rect.right, box.right) - Math.max(rect.left, box.left);
      facts.push({
        mark: markValue,
        relation,
        signature: entry.signature,
        depth,
        adjacent: gap <= 64 && across > 0,
        items: [...(relation === "own" ? entry.heldItems : entry.items)],
      });
    }
    return facts;
  };
}

/** Each list's signature before an action, by its mark. */
export type ListsBefore = Readonly<Record<string, string>>;

/**
 * The list a field's lookup answers in. A list the field names comes first.
 * Otherwise a floating list that opened or changed since the action began,
 * else one already open right beside the field. A list in the field's own
 * box counts only when it appeared or changed since then: before that it is
 * what the field holds. Another field's list never counts. When two remain,
 * the one beside the field, then the nearer one in the page, is the field's;
 * a tie names none.
 */
export function pickLookupList(
  lists: readonly ListboxFacts[],
  before: ListsBefore | null,
  freshOnly = false,
  allowChanged = false,
): string | null {
  const owned = lists.find((list) => list.relation === "owned");
  if (owned) return owned.mark;
  const changed = (list: ListboxFacts) =>
    before !== null && before[list.mark] !== list.signature;
  const popups = lists.filter((list) => list.relation === "popup");
  let fresh: ListboxFacts[];
  if (before === null) {
    fresh = popups;
  } else if (freshOnly) {
    const newlyOpened = popups.filter(
      (list) => before[list.mark] === undefined,
    );
    fresh =
      newlyOpened.length > 0 || !allowChanged
        ? newlyOpened
        : popups.filter((list) => list.adjacent && changed(list));
  } else {
    fresh = popups.filter(changed);
  }
  let pool =
    fresh.length || freshOnly ? fresh : popups.filter((list) => list.adjacent);
  if (!pool.length)
    pool = lists.filter((list) => list.relation === "own" && changed(list));
  if (pool.length > 1 && pool.some((list) => list.adjacent))
    pool = pool.filter((list) => list.adjacent);
  if (pool.length > 1) {
    const deepest = Math.max(...pool.map((list) => list.depth));
    pool = pool.filter((list) => list.depth === deepest);
  }
  return pool.length === 1 ? pool[0]!.mark : null;
}

/** What the field holds in the list inside its own box, when it has one. */
export function heldItems(lists: readonly ListboxFacts[]): string[] | null {
  const held = lists.filter((list) => list.relation === "own");
  return held.length ? held.flatMap((list) => list.items) : null;
}

/** Serialize only this fixed reader, never page or model JavaScript. */
export function withListboxReader<Arg, Result>(
  read: (element: Element, arg: Arg, facts: ListboxReader) => Result,
): (element: Element, arg: Arg) => Result {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const compile = new Function(
    `return (element,arg)=>{const facts=(${createListboxReader.toString()})([element],${JSON.stringify(APPLY_LISTBOX_TRIGGER_SELECTOR)});return (${read.toString()})(element,arg,facts);}`,
  ) as () => (element: Element, arg: Arg) => Result;
  return compile();
}

/** The same reader for every field of a page read at once. */
export function withListboxesReader<Arg, Result>(
  read: (elements: Element[], arg: Arg, facts: ListboxReader) => Result,
): (elements: Element[], arg: Arg) => Result {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const compile = new Function(
    `return (elements,arg)=>{const facts=(${createListboxReader.toString()})(elements,${JSON.stringify(APPLY_LISTBOX_TRIGGER_SELECTOR)});return (${read.toString()})(elements,arg,facts);}`,
  ) as () => (elements: Element[], arg: Arg) => Result;
  return compile();
}
