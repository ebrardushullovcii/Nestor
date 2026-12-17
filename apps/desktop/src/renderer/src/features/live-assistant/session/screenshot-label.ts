import type { LiveMeetingState } from "@nestor/contracts";

export function screenshotLabel(meeting?: LiveMeetingState | null) {
  if (meeting?.disconnected)
    return "Tab disconnected. Choose a source in Quick settings.";
  if (meeting?.kind === "tab")
    return "Capture only the selected tab and ask AI · " + meeting.title;
  return meeting
    ? "Capture meeting window and ask AI · " + meeting.title
    : "Capture the display under the pointer and ask AI";
}
