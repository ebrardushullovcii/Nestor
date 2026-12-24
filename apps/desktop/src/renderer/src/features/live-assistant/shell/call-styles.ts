/** Underline tabs in calls, prep and review: small, together at the start. */
export const CALL_TABS =
  "flex h-10 w-full max-w-none flex-none gap-4.5 overflow-x-auto px-4 [scrollbar-width:none]";
export const CALL_TAB =
  "px-0 text-(length:--text-small) font-medium text-muted-foreground hover:text-primary data-[state=on]:font-semibold data-[state=on]:text-primary";

/** The brief's section and what is under its tabs: they fill the page. */
export const BRIEF =
  "flex min-h-74 min-w-0 flex-[1_1_0] flex-col [overflow-wrap:anywhere]";
export const BRIEF_BODY =
  "flex min-h-0 flex-[1_1_0] flex-col overflow-y-auto pt-3 pr-2 pb-4 pl-4";
