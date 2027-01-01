import { Sparkles } from "lucide-react";

import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import {
  HEADER_TOOL_ACTIVE_CLASS,
  HEADER_TOOL_CLASS,
  HEADER_TOOL_ICON_CLASS,
  HEADER_TOOL_LABEL_CLASS,
} from "../shared/tools/header-tool";
import {
  formatJobFinderShortcutCombo,
  getJobFinderAriaKeyshortcuts,
  type JobFinderPlatform,
} from "../shared/navigation/job-finder-shortcuts";
import { useAssistant } from "../shared/tools/assistant-provider";

/**
 * The button beside the browser launcher that shows or hides the assistant.
 * A dot after it says the assistant is still working while the sidebar is
 * hidden.
 */
export function AssistantToggle(props: { platform: JobFinderPlatform }) {
  const assistant = useAssistant();
  if (!assistant) return null;
  const label = assistant.open ? "Hide the assistant" : "Open the assistant";
  const shortcut =
    props.platform === "darwin"
      ? "⌘ I"
      : formatJobFinderShortcutCombo("mod+i", props.platform);
  return (
    <HintTip
      content={
        assistant.working && !assistant.open
          ? `${label} · Assistant is working in the background`
          : label
      }
      shortcut={shortcut}
    >
      <button
        aria-keyshortcuts={getJobFinderAriaKeyshortcuts(
          "mod+i",
          props.platform,
        )}
        aria-label={
          assistant.working && !assistant.open ? `${label} (working)` : label
        }
        aria-pressed={assistant.open}
        className={cn(
          HEADER_TOOL_CLASS,
          assistant.open && HEADER_TOOL_ACTIVE_CLASS,
        )}
        data-assistant-toggle
        onClick={assistant.toggle}
        type="button"
      >
        <span className={HEADER_TOOL_ICON_CLASS}>
          <Sparkles aria-hidden="true" className="size-4 shrink-0" />
        </span>
        <span className={HEADER_TOOL_LABEL_CLASS}>Assistant</span>
        {/* After the label (the icon, when the label folds away), as the other
            tools' counts are: on the icon's corner it covered the sparkle. */}
        {assistant.working && !assistant.open ? (
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full bg-primary motion-safe:animate-pulse-brief"
            data-assistant-working-dot
          />
        ) : null}
      </button>
    </HintTip>
  );
}
