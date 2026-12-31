import type { ApplyWriteResult } from "@nestor/contracts";
import type { ElementHandle, Locator } from "playwright";
import {
  COMBINED_CONTROL_RESULT_STATE_ARG,
  finalizeControlResultState,
  type CombinedControlResultBundle,
} from "./control-result-state";

import {
  resolveSingleControl,
  presentControl,
  evaluatePresent,
} from "./present-control/evaluate-present";

import {
  inspectClickTarget,
  scrollAndInspectClickTarget,
  comboboxTriggerForFailure,
} from "./present-control/click-target";
import {
  blurAndEscapeActive,
  findNeutralBackgroundPoint,
  clickNeutralBackground,
} from "./present-control/click-neutral-background";
import {
  type ToggleFacts,
  readToggleAndTarget,
  scrollAndReadToggleAndTarget,
  readToggleAndControlState,
  activateAndReadToggleState,
} from "./present-control/read-toggle";

/**
 * Presses the observed element once. If it is off-screen, scroll it into
 * view; if its click point is covered, centre it. Then check again and
 * report any remaining obstruction without waiting for it to clear.
 */
export async function clickPresent(
  locator: Locator,
  signal?: AbortSignal,
  options?: { checkPressability?: boolean },
): Promise<void> {
  let element = await resolveSingleControl(locator);
  try {
    let target = await inspectClickTarget(
      element,
      Boolean(options?.checkPressability),
    );
    if ("error" in target && target.pressabilityError) {
      throw new Error(target.error);
    }
    let switchedToComboboxTrigger = false;
    for (const block of ["nearest", "center"] as const) {
      if (!("error" in target)) break;
      if (block !== ("covered" in target ? "center" : "nearest")) continue;
      // Scrolling with behavior: "instant" settles normal layout synchronously
      // via getBoundingClientRect() without waiting on requestAnimationFrame
      // (which stalls ~32ms on hidden Electron tabs); only sleep 100ms if the
      // target is still unreachable (e.g. a virtualized list redrawing on scroll).
      target = await scrollAndInspectClickTarget(element, block);
      if (
        "error" in target &&
        target.error === "Stale or missing control; observe again."
      ) {
        await element.dispose();
        element = await resolveSingleControl(locator);
        target = await inspectClickTarget(element);
      }
      if (
        "error" in target &&
        (target.noPoint || target.covered) &&
        !target.dismissiblePopup
      ) {
        // Composite comboboxes (e.g. react-select) place an invisible/subpixel
        // dummy input off-screen or layer their own placeholder over the narrow
        // input inside the control box. Resolve the outer trigger immediately
        // instead of sleeping 100ms on an input scrolling can never uncover.
        const trigger = await comboboxTriggerForFailure(
          element,
          Boolean(target.noPoint),
        );
        if (trigger) {
          const triggerTarget = await inspectClickTarget(trigger);
          if (!("error" in triggerTarget)) {
            await element.dispose();
            element = trigger;
            target = triggerTarget;
            switchedToComboboxTrigger = true;
            break;
          }
          const scrolledTriggerTarget = await scrollAndInspectClickTarget(
            trigger,
            "center",
          );
          if (!("error" in scrolledTriggerTarget)) {
            await element.dispose();
            element = trigger;
            target = scrolledTriggerTarget;
            switchedToComboboxTrigger = true;
            break;
          }
          await trigger.dispose();
        }
      }
      if ("error" in target) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        await element.dispose();
        element = await resolveSingleControl(locator);
        target = await inspectClickTarget(element);
      }
    }
    if ("error" in target && target.covered && target.dismissiblePopup) {
      // An unrelated open popup/listbox (such as a sibling field's "No Items."
      // menu) can cover an adjacent control. Dismiss it by blurring/escaping
      // focus first, and if still open, clicking a safe neutral background
      // point outside the popup.
      signal?.throwIfAborted();
      await blurAndEscapeActive(element);
      await element.dispose();
      element = await presentControl(locator);
      target = await inspectClickTarget(element);
      if ("error" in target && target.covered && target.dismissiblePopup) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        await element.dispose();
        element = await presentControl(locator);
        target = await inspectClickTarget(element);
      }
      if ("error" in target && target.covered && target.dismissiblePopup) {
        const neutral = await findNeutralBackgroundPoint(element).catch(
          () => null,
        );
        if (neutral) {
          signal?.throwIfAborted();
          await clickNeutralBackground(
            element,
            neutral,
            Boolean(target.framed),
          );
          await element.dispose();
          element = await presentControl(locator);
          target = await inspectClickTarget(element);
          if ("error" in target && target.covered) {
            await new Promise((resolve) => setTimeout(resolve, 80));
            await element.dispose();
            element = await presentControl(locator);
            target = await inspectClickTarget(element);
          }
        }
      }
    }
    if (
      !switchedToComboboxTrigger &&
      "error" in target &&
      (target.noPoint || target.covered)
    ) {
      // A combobox can draw a visible trigger around a zero/subpixel input or
      // render its own placeholder over a narrow search input inside the box.
      const trigger = await comboboxTriggerForFailure(
        element,
        Boolean(target.noPoint),
      );
      if (trigger) {
        await element.dispose();
        element = trigger;
        target = await inspectClickTarget(element);
        if ("error" in target) {
          target = await scrollAndInspectClickTarget(element, "center");
          if ("error" in target) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            target = await inspectClickTarget(element);
          }
        }
      }
    }
    if ("error" in target) throw new Error(target.error);
    signal?.throwIfAborted();
    await element.click({
      timeout: 0,
      force: true,
      scroll: "none",
      position: target.position,
    });
  } finally {
    await element.dispose();
  }
}

/**
 * Sets a checkbox, radio or switch once and reports what it became. One a
 * person can reach gets a click; a hidden or covered one is activated the way
 * its own label activates it. Nothing waits for it to become clickable: a box
 * that does not change says so at once, with its label, so the model can
 * press the label or try another way.
 */
export async function setPresentToggle(
  locator: Locator,
  checked: boolean,
): Promise<NonNullable<ApplyWriteResult["controlState"]>> {
  const readState = async (handle?: ElementHandle) => {
    if (handle) {
      const res = await handle
        .evaluate(readToggleAndControlState, {
          stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
        })
        .catch(() => ({ stale: true as const }));
      if (!res.stale) return res;
    }
    const res = await evaluatePresent(locator, readToggleAndControlState, {
      stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
    });
    if (res.stale) throw new Error("Stale or missing control; observe again.");
    return res;
  };
  let element = await resolveSingleControl(locator);
  try {
    const initial = await element.evaluate(readToggleAndTarget, {
      wanted: checked,
      stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
    });
    if (initial.stale) {
      throw new Error("Stale or missing control; observe again.");
    }
    let before = initial.toggle;
    let fastPosition = initial.fastPosition;
    if (before.checked === checked) {
      return finalizeControlResultState(initial.bundle);
    }
    if (before.disabled) throw new Error("The control is disabled.");
    if (!before.reachable) {
      // Off screen or under a sticky bar: bring it, and what sits beside it,
      // to the middle of the view, as a person scrolling to it would.
      const scrolled = await element.evaluate(scrollAndReadToggleAndTarget);
      if (scrolled.stale) {
        await element.dispose();
        element = await resolveSingleControl(locator);
        const reread = await element.evaluate(readToggleAndTarget, {
          wanted: checked,
          stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
        });
        if (reread.stale)
          throw new Error("Stale or missing control; observe again.");
        before = reread.toggle;
        fastPosition = reread.fastPosition;
      } else {
        before = scrolled.toggle;
        fastPosition = scrolled.fastPosition;
      }
    }
    let afterRes: {
      toggle: ToggleFacts;
      bundle: CombinedControlResultBundle;
    };
    if (before.reachable) {
      if (fastPosition) {
        await element.click({
          timeout: 0,
          force: true,
          scroll: "none",
          position: fastPosition,
        });
      } else {
        await clickPresent(locator);
      }
      afterRes = await readState(element);
    } else {
      const activated = await element
        .evaluate(activateAndReadToggleState, {
          stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
        })
        .catch(() => ({ stale: true as const }));
      afterRes = activated.stale ? await readState() : activated;
    }
    // A click the site did not take on its drawn box: the element's own
    // activation is what its label does.
    if (afterRes.toggle.checked !== checked && before.reachable) {
      const activated = await element
        .evaluate(activateAndReadToggleState, {
          stateArg: COMBINED_CONTROL_RESULT_STATE_ARG,
        })
        .catch(() => ({ stale: true as const }));
      afterRes = activated.stale ? await readState() : activated;
    }
    // Custom-styled radio/checkbox pills (e.g. Workable YES/NO cards) often hide
    // the native input or wrap a descendant label inside [role='radio'] and bind
    // React handlers on that visible label.
    if (afterRes.toggle.checked !== checked) {
      let labelHandle: ElementHandle | null = null;
      const handle = await element.evaluateHandle((node) => {
        const input =
          node instanceof HTMLInputElement &&
          (node.type === "checkbox" || node.type === "radio")
            ? node
            : null;
        const descendantLabels =
          node instanceof Element &&
          node.matches("[role='radio'], [role='checkbox'], [role='switch']")
            ? Array.from(node.querySelectorAll("label"))
            : [];
        const candidates = [
          ...(input?.labels ? Array.from(input.labels) : []),
          node instanceof Element ? node.closest("label") : null,
          ...(descendantLabels.length === 1 ? descendantLabels : []),
        ].filter((candidate): candidate is HTMLLabelElement =>
          Boolean(candidate),
        );
        for (const label of candidates) {
          const rect = label.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          const style = getComputedStyle(label);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            style.visibility === "collapse" ||
            style.opacity === "0"
          )
            continue;
          return label;
        }
        return null;
      });
      labelHandle = handle.asElement();
      if (!labelHandle) await handle.dispose();
      if (labelHandle) {
        try {
          await labelHandle.evaluate((node) =>
            (node as Element).scrollIntoView({
              block: "center",
              inline: "center",
              behavior: "instant",
            }),
          );
          const labelTarget = await inspectClickTarget(labelHandle);
          if (!("error" in labelTarget)) {
            await labelHandle.click({
              timeout: 0,
              force: true,
              scroll: "none",
              position: labelTarget.position,
            });
            afterRes = await readState(element);
          }
        } finally {
          await labelHandle.dispose();
        }
      }
    }
    if (afterRes.toggle.checked === checked || afterRes.toggle.checked === null)
      return finalizeControlResultState(afterRes.bundle);
    const name = before.label ? ` "${before.label}"` : "";
    throw new Error(
      `The box${name} stayed ${afterRes.toggle.checked ? "checked" : "unchecked"} after it was pressed${before.reachable ? "" : "; the box itself is hidden or covered on the page"}.`,
    );
  } finally {
    await element.dispose();
  }
}
