import { HintTip } from "@renderer/components/ui/tooltip";

import { type DesktopBrowserState } from "@nestor/contracts";
import {
  JOB_FINDER_BROWSER_LABEL,
  OPEN_JOB_FINDER_BROWSER_ACTION,
} from "../../shared/navigation/job-finder-browser-handoff-copy";

import { HEADER_ATTENTION_BADGE_STYLE } from "../../shared/tools/header-tool-count";

import type { BrowserCommand, BrowserStatus } from "../browser-peek-state";

import type { BrowserBridge, BrowserPeekRefs } from "../browser-peek-types";

import { BrowserGlyph } from "./browser-glyph";

export function BrowserPeekTrigger({
  state,
  activity,
  shown,
  triggerRef,
  bridge,
  command,
}: {
  state: DesktopBrowserState;
  activity: BrowserStatus;
  shown: boolean;
  triggerRef: BrowserPeekRefs["triggerRef"];
  bridge: BrowserBridge | undefined;
  command: BrowserCommand;
}) {
  const { status, triggerState } = activity;
  // The dot means the browser wants a look: working, waiting on the person,
  // or theirs to drive. A browser that is only open and idle ("Ready") has
  // nothing to say, so it shows no mark (its name still says Ready).
  const quietTrigger = triggerState === "closed" || triggerState === "open";
  const openPageCount = state.tabs.filter(
    (tab) => tab.url !== "about:blank",
  ).length;
  const hiddenPagesNote =
    !shown && openPageCount > 0
      ? openPageCount === 1
        ? "1 open tab kept — click to return without losing your form"
        : `${openPageCount} open tabs kept — click to return without losing your forms`
      : null;
  const browserTriggerHint =
    triggerState === "needs-you"
      ? state.attention?.title && state.attention?.detail
        ? `${JOB_FINDER_BROWSER_LABEL} needs you · ${state.attention.title} — ${state.attention.detail}`
        : state.attention?.title
          ? `${JOB_FINDER_BROWSER_LABEL} needs you · ${state.attention.title} — click to open and complete this step`
          : `${JOB_FINDER_BROWSER_LABEL} needs your attention — click to open and continue`
      : `${JOB_FINDER_BROWSER_LABEL} · ${status}${hiddenPagesNote ? ` · ${hiddenPagesNote}` : ""}`;

  return (
    <HintTip content={browserTriggerHint} side="bottom">
      <button
        ref={triggerRef}
        className={`browser-peek-trigger is-${triggerState}`}
        data-status-slot={quietTrigger ? "empty" : "filled"}
        type="button"
        disabled={!bridge}
        aria-label={`${OPEN_JOB_FINDER_BROWSER_ACTION} · ${status}${hiddenPagesNote ? ` · ${hiddenPagesNote}` : ""}`}
        onClick={() => void command({ type: "open" })}
      >
        <span className="browser-trigger-icon">
          <BrowserGlyph size={16} />
        </span>
        {/* Same collapse as Tasks and Needs you: below 1100px the toolbar has
              to fit beside the section nav, and this label was the one that
              never gave way, so the toolbar overflowed onto "More". */}
        <span className="browser-trigger-label hidden @min-[75rem]/shell-header:inline">
          Browser
        </span>
        {/* The status follows the label (the glyph, when the label folds
              away below 1200px), where the other tools put their counts, so it
              never covers the glyph. With its label and nothing to show, the
              slot's width comes back as even padding and the label stays
              centred. */}
        {/* The slot is always drawn at one width (empty when there is
              nothing to say), so closed ↔ ready ↔ working never moves the
              header's other tools sideways. */}
        <span
          className={`browser-trigger-badge${quietTrigger ? " is-empty" : ""}`}
          style={
            triggerState === "needs-you"
              ? HEADER_ATTENTION_BADGE_STYLE
              : undefined
          }
          aria-hidden="true"
          data-browser-trigger-slot
          data-browser-trigger-status={quietTrigger ? undefined : true}
        >
          {triggerState === "needs-you" ? "!" : ""}
        </span>
      </button>
    </HintTip>
  );
}
