const SERVICES: Record<string, string> = {
  "meet.google.com": "Google Meet",
  "zoom.us": "Zoom",
  "teams.microsoft.com": "Microsoft Teams",
  "teams.live.com": "Microsoft Teams",
  "webex.com": "Webex",
};

/** A meeting link in words, and whether it can be joined. */
export function LiveMeetingPlace(place: string | null) {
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
