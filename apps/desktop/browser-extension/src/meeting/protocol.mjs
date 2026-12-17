/* global URL */
export function provider(url) {
  if (!url) return;
  let target;
  try {
    target = new URL(url);
  } catch {
    return;
  }
  if (
    target.protocol !== "https:" ||
    target.port ||
    target.username ||
    target.password
  )
    return;
  const domain = target.hostname;
  if (domain === "meet.google.com") return "Meet";
  if (
    ["teams.microsoft.com", "teams.live.com", "teams.cloud.microsoft"].includes(
      domain,
    )
  )
    return "Teams";
  if (/(?:^|\.)zoom\.(?:us|com)$/.test(domain)) return "Zoom";
}

const optional = [
  "participantAudio",
  "meetingChat",
  "participants",
  "cropPresentation",
];
const flags = [
  "paused",
  "speakerNames",
  "captionNames",
  "visualSpeaker",
  "detectSharing",
];
export function parseCommand(raw) {
  if (typeof raw !== "string" || raw.length > 1024) return;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return;
  }
  if (
    value?.type === "settings" &&
    flags.every((key) => typeof value[key] === "boolean")
  )
    return Object.fromEntries(
      [
        "type",
        ...flags,
        ...optional.filter((key) => typeof value[key] === "boolean"),
      ].map((key) => [key, value[key]]),
    );
  if (
    value?.type === "capture" &&
    typeof value.id === "string" &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value.id)
  )
    return {
      type: "capture",
      id: value.id,
      ...(value.sample === true ? { sample: true } : {}),
    };
}
