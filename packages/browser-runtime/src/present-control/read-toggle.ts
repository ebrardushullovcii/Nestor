import {
  COMBINED_CONTROL_RESULT_STATE_ARG,
  readBaseControlResultState,
  type CombinedControlResultBundle,
} from "../control-result-state";
import type { Point } from "./read-click-target";

export interface ToggleFacts {
  checked: boolean | null;
  disabled: boolean;
  reachable: boolean;
  label: string;
}

function readToggle(node: Element): ToggleFacts {
  const input =
    node instanceof HTMLInputElement &&
    (node.type === "checkbox" || node.type === "radio")
      ? node
      : null;
  const box = node.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const hit =
    box.width && box.height && x >= 0 && y >= 0
      ? (node.getRootNode() as Document | ShadowRoot).elementFromPoint(x, y)
      : null;
  let shown = true;
  for (
    let at: Element | null = node;
    at;
    at =
      at.parentElement ??
      (at.getRootNode() instanceof ShadowRoot
        ? (at.getRootNode() as ShadowRoot).host
        : null)
  ) {
    const style = getComputedStyle(at);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      style.opacity === "0"
    )
      shown = false;
  }
  const label = (
    input?.labels?.[0]?.textContent ??
    node.getAttribute("aria-label") ??
    node.closest("label")?.textContent ??
    node.textContent ??
    ""
  )
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 100);
  // A row that draws its box inside itself, or says it is chosen, as a
  // prompt's options do (aria-selected).
  const inner =
    input || node.hasAttribute("aria-checked")
      ? []
      : Array.from(
          node.querySelectorAll(
            "input[type='checkbox'], input[type='radio'], [role='checkbox'][aria-checked], [role='radio'][aria-checked], [role='switch'][aria-checked]",
          ),
        );
  const drawnBox = inner.length === 1 ? inner[0]! : null;
  // Custom React radio/checkbox pills (e.g. Workable) sometimes render a
  // hidden native input inside a visible [role='radio'][aria-checked] wrapper
  // and update only the wrapper's aria-checked attribute on click.
  const enclosingAriaToggle =
    input && !shown
      ? node.parentElement?.closest(
          "[role='checkbox'][aria-checked], [role='radio'][aria-checked], [role='switch'][aria-checked]",
        )
      : null;
  return {
    checked: input
      ? input.checked ||
        enclosingAriaToggle?.getAttribute("aria-checked") === "true"
      : node.hasAttribute("aria-checked")
        ? node.getAttribute("aria-checked") === "true"
        : drawnBox
          ? drawnBox instanceof HTMLInputElement
            ? drawnBox.checked
            : drawnBox.getAttribute("aria-checked") === "true"
          : node.hasAttribute("aria-selected")
            ? node.getAttribute("aria-selected") === "true"
            : null,
    disabled:
      (input?.disabled ?? false) ||
      node.getAttribute("aria-disabled") === "true",
    reachable: shown && hit !== null && (hit === node || node.contains(hit)),
    label,
  };
}

// Lightweight combined browser evaluators (~4KB instead of ~65KB) for
// setPresentToggle: avoids embedding 60KB of readClickTarget/combobox readers.
// eslint-disable-next-line @typescript-eslint/no-implied-eval
export const readToggleAndTarget = (
  new Function(
    `return (node, arg) => {
    if (!node.isConnected) return { stale: true };
    const toggle = (${readToggle.toString()})(node);
    let fastPosition = null;
    if (toggle.checked !== arg.wanted && !toggle.disabled && toggle.reachable && window === window.top) {
      const box = node.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        fastPosition = { x: box.width / 2, y: box.height / 2 };
      }
    }
    const base = toggle.checked === arg.wanted
      ? (${readBaseControlResultState.toString()})(node, arg.stateArg.listboxTriggerSelector)
      : null;
    return {
      stale: false,
      toggle,
      fastPosition,
      bundle: base ? { base, custom: null, ownListboxItems: null } : null,
    };
  }`,
  ) as () => (
    node: Element,
    arg: {
      wanted: boolean;
      stateArg: typeof COMBINED_CONTROL_RESULT_STATE_ARG;
    },
  ) =>
    | { stale: true }
    | {
        stale: false;
        toggle: ToggleFacts;
        fastPosition: Point | null;
        bundle: CombinedControlResultBundle | null;
      }
)();

// eslint-disable-next-line @typescript-eslint/no-implied-eval
export const scrollAndReadToggleAndTarget = (
  new Function(
    `return (node) => {
    if (!node.isConnected) return { stale: true };
    node.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const toggle = (${readToggle.toString()})(node);
    let fastPosition = null;
    if (toggle.reachable && window === window.top) {
      const box = node.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        fastPosition = { x: box.width / 2, y: box.height / 2 };
      }
    }
    return { stale: false, toggle, fastPosition };
  }`,
  ) as () => (
    node: Element,
  ) =>
    | { stale: true }
    | { stale: false; toggle: ToggleFacts; fastPosition: Point | null }
)();

// eslint-disable-next-line @typescript-eslint/no-implied-eval
export const readToggleAndControlState = (
  new Function(
    `return (node, arg) => {
    if (!node.isConnected) return { stale: true };
    const toggle = (${readToggle.toString()})(node);
    const base = (${readBaseControlResultState.toString()})(node, arg.stateArg.listboxTriggerSelector);
    return { stale: false, toggle, bundle: { base, custom: null, ownListboxItems: null } };
  }`,
  ) as () => (
    node: Element,
    arg: { stateArg: typeof COMBINED_CONTROL_RESULT_STATE_ARG },
  ) =>
    | { stale: true }
    | {
        stale: false;
        toggle: ToggleFacts;
        bundle: CombinedControlResultBundle;
      }
)();

// eslint-disable-next-line @typescript-eslint/no-implied-eval
export const activateAndReadToggleState = (
  new Function(
    `return async (node, arg) => {
    if (!node.isConnected) return { stale: true };
    node.click();
    await Promise.resolve();
    if (!node.isConnected) return { stale: true };
    const toggle = (${readToggle.toString()})(node);
    const base = (${readBaseControlResultState.toString()})(node, arg.stateArg.listboxTriggerSelector);
    return { stale: false, toggle, bundle: { base, custom: null, ownListboxItems: null } };
  }`,
  ) as () => (
    node: Element,
    arg: { stateArg: typeof COMBINED_CONTROL_RESULT_STATE_ARG },
  ) => Promise<
    | { stale: true }
    | {
        stale: false;
        toggle: ToggleFacts;
        bundle: CombinedControlResultBundle;
      }
  >
)();
