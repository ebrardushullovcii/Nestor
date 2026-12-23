import { LiveMeetingPlace } from "@nestor/contracts";
import { Video } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";

/** Opens the meeting in the default browser; nothing for a place in words. The page itself says where. */
export function JoinMeeting({ place }: { place: string | null }) {
  const [failed, setFailed] = useState(false);
  const meeting = LiveMeetingPlace(place);
  if (!meeting?.url) return null;
  const { url, label } = meeting;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      title={"Opens " + label}
      onClick={() => {
        setFailed(false);
        window.nestor.liveAssistant
          .openMeeting(url)
          .catch(() => setFailed(true));
      }}
    >
      <Video />
      {failed ? "Couldn’t open it. Retry" : "Join"}
    </Button>
  );
}
