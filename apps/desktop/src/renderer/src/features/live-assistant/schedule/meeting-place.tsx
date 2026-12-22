import { Video } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";

const SERVICES: Record<string, string> = {
  "meet.google.com": "Google Meet",
  "zoom.us": "Zoom",
  "teams.microsoft.com": "Microsoft Teams",
  "teams.live.com": "Microsoft Teams",
  "webex.com": "Webex",
};

/** A meeting link in words, and whether it can be joined. */
export function meetingPlace(place: string | null) {
  if (!place) return null;
  let url: URL;
  try {
    url = new URL(place);
  } catch {
    return { label: place, url: null };
  }
  if (!/^https?:$/.test(url.protocol)) return { label: place, url: null };
  const known = Object.keys(SERVICES).find(
    (host) => url.hostname === host || url.hostname.endsWith("." + host),
  );
  const label = known && SERVICES[known];
  return { label: label ?? url.hostname.replace(/^www\./, ""), url: place };
}

/** Opens the meeting in the default browser; nothing for a place in words. */
export function JoinMeeting({ place }: { place: string | null }) {
  const [failed, setFailed] = useState(false);
  const meeting = meetingPlace(place);
  if (!meeting?.url) return null;
  const { url, label } = meeting;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={() => {
        setFailed(false);
        window.nestor.liveAssistant
          .openMeeting(url)
          .catch(() => setFailed(true));
      }}
    >
      <Video />
      {failed ? "Couldn’t open it. Retry" : "Join " + label}
    </Button>
  );
}
