import {
  APPLY_CONTROL_SELECTOR,
  APPLY_LISTBOX_TRIGGER_SELECTOR,
} from "@nestor/contracts";

export const APPLY_ACTION_SELECTOR = `:is(button, input[type='submit'], input[type='button'], [role='button'], [role='tab']):not(${APPLY_LISTBOX_TRIGGER_SELECTOR})`;

// A tab implemented as an anchor keeps its panel-navigation semantics and
// has one action handle, rather than a second ordinary-link handle.
export const APPLY_LINK_SELECTOR = `a[href]:not([role='tab'], ${APPLY_LISTBOX_TRIGGER_SELECTOR})`;

/**
 * Everything else a person could press.
 *
 * Sites are built out of divs with click handlers, cards, and tiles as often
 * as they are out of buttons. A harness that can only press a `<button>`
 * cannot use the web.
 */
export const APPLY_CLICKABLE_SELECTOR =
  "[onclick], [role='link'], [role='menuitem'], [role='tab'], [role='option'], [data-testid], [class*='card'], [class*='tile'], summary, label[for], [data-dropzone], [data-drop], [aria-dropeffect], [ondrop], [class*='dropzone' i]";

export const APPLY_STEP_LABEL_SELECTOR =
  "[aria-current='step'], [role='progressbar'], [aria-label*='step' i]";

export const CLOSED_SHADOW_SELECTOR = `${APPLY_CONTROL_SELECTOR}, ${APPLY_ACTION_SELECTOR}, ${APPLY_LINK_SELECTOR}, ${APPLY_CLICKABLE_SELECTOR}`;

export const APPLY_PAGE_SELECTORS = {
  controls: APPLY_CONTROL_SELECTOR,
  listboxTriggers: APPLY_LISTBOX_TRIGGER_SELECTOR,
  actions: APPLY_ACTION_SELECTOR,
  links: APPLY_LINK_SELECTOR,
  validationErrors: "[role='alert'], [aria-live='assertive']",
  headings: "h1, h2, h3, [role='heading']",
  clickables: APPLY_CLICKABLE_SELECTOR,
};
