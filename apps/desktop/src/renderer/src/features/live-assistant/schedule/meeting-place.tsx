import { LiveMeetingPlace } from "@nestor/contracts";
import { Video } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";

/** The place is a link to a meeting, and not a place in words. */
export const isOnline = (place: string | null) =>
  !!LiveMeetingPlace(place)?.url;

/**
 * Opens the meeting in the default browser; nothing for a place in words. The
 * page itself says where. It starts no call, so the button that does stands by it.
 */
export function OpenMeeting({ place }: { place: string | null }) {
  const [failed, setFailed] = useState(false);
  const meeting = LiveMeetingPlace(place);
  if (!meeting?.url) return null;
  const { url, label } = meeting;
  return (
    <Button
      type="button"
      size="sm"
      variant="soft"
      title={`Join via ${label}. Start Live Assistant separately in Nestor.`}
      onClick={() => {
        setFailed(false);
        window.nestor.liveAssistant
          .openMeeting(url)
          .catch(() => setFailed(true));
      }}
    >
      <Video />
      {failed ? "Couldn’t open it. Retry" : "Open meeting"}
    </Button>
  );
}
