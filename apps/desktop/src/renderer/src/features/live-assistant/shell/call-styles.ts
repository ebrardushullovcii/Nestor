import { cva } from "class-variance-authority";

/** Underline tabs in calls, prep and review: small, together at the start. */
export const CALL_TABS =
  "flex h-10 w-full max-w-none flex-none gap-4.5 overflow-x-auto px-5 [scrollbar-width:none]";
export const CALL_TAB =
  "px-0 text-(length:--text-small) font-medium text-muted-foreground hover:text-primary data-[state=on]:font-semibold data-[state=on]:text-primary";

/** The question box: one rounded field holding attach, text and send. */
export const CALL_COMPOSER =
  "flex min-w-0 flex-none items-end gap-1.5 rounded-(--radius-panel) border border-(--call-field-border) bg-(--field) p-1.5 shadow-xs focus-within:border-(--field-focus-border) focus-within:shadow-(--field-focus-shadow) popup-short:p-0.75";
export const COMPOSER_FIELD =
  "h-auto min-w-0 flex-1 border-0 bg-transparent p-1.5 text-(length:--text-small) leading-5 shadow-none outline-none focus-visible:bg-transparent focus-visible:shadow-none disabled:bg-transparent";
export const COMPOSER_SEND =
  "rounded-(--radius-button) bg-(--primary-fill) text-(--primary-fill-foreground) enabled:hover:bg-(--primary-fill-hover) disabled:bg-(--primary-fill) disabled:text-(--primary-fill-foreground) disabled:opacity-65 aria-disabled:bg-(--primary-fill) aria-disabled:text-(--primary-fill-foreground)";

/**
 * A native select inside the popup's quick settings. Radix `Select` would
 * portal its list outside the flyout and close the hover preview.
 */
export const INLINE_SELECT =
  "min-w-0 rounded-md border border-(--surface-panel-border) bg-(--surface-panel) px-1 py-1";

/**
 * The brief's section, tab strip and body: it fills the column beside a call
 * and stays short inline. The tabs go to `SegmentedControl`, whose `cn` lets
 * the inline gap and padding win over `CALL_TABS`.
 */
export const briefSlots = {
  section: cva("flex min-w-0 flex-col [overflow-wrap:anywhere]", {
    variants: {
      layout: {
        panel: "",
        workspace: "min-h-74 flex-[1_1_0]",
        inline: "[&_[role=log]]:max-h-64",
      },
    },
  }),
  tabs: cva("", {
    variants: {
      layout: {
        panel: "",
        workspace: CALL_TABS,
        inline: [CALL_TABS, "mb-3 gap-3 px-0"],
      },
    },
  }),
  body: cva("", {
    variants: {
      layout: {
        panel: "",
        workspace:
          "flex min-h-0 flex-[1_1_0] flex-col overflow-y-auto px-5 pt-3 pb-4",
        inline: "",
      },
    },
  }),
};

/** Suggestions in a short popup: text and actions share one row. */
export const SUGGESTION =
  "grid min-w-0 gap-0.5 rounded-(--radius-panel) border border-(--call-guide) bg-(--surface-panel-raised) px-2.5 py-2 popup-short:*:first:col-span-full popup-short:has-[[data-slot=suggestion-actions]]:grid-cols-[minmax(0,1fr)_auto] popup-short:has-[[data-slot=suggestion-actions]]:items-center popup-short:has-[[data-slot=suggestion-actions]]:gap-x-1 popup-short:has-[[data-slot=suggestion-actions]]:px-1.5 popup-short:has-[[data-slot=suggestion-actions]]:py-1";
