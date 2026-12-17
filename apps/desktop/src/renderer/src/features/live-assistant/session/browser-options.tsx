import type { LiveAssistantSettings } from "@nestor/contracts";
import { ToggleSetting } from "../settings/setting-fields";
import { useLiveValue } from "../state/live-store";
import { Switch } from "@renderer/components/ui/switch";

type Questions = LiveAssistantSettings["questions"];
const controls = [
  [
    "participants",
    "Show visible participants",
    "Shows names and available mute, camera and hand indicators from visible tiles. The list may be incomplete.",
  ],
  [
    "meetingChat",
    "Use meeting chat",
    "Preview up to three visible messages in Answers. Choose a message to add to your draft before sending.",
  ],
  [
    "cropPresentation",
    "Capture presentation only",
    "Requires a labelled remote presentation in the connected tab. Blocks screenshots if the area is unclear. Overlays inside the area can still appear.",
  ],
] as const;

export function BrowserOptions({
  questions,
  save,
  compact,
}: {
  questions: Questions;
  save: (patch: Partial<Questions>) => void;
  compact?: boolean;
}) {
  const rows = controls.map(([key, label, hint]) => {
    const onChange = (value: boolean) => save({ [key]: value });
    if (!compact)
      return (
        <ToggleSetting
          key={key}
          label={label}
          hint={hint}
          checked={questions[key]}
          onChange={onChange}
        />
      );
    return (
      <div key={key} className="grid gap-1">
        <label className="flex items-center justify-between gap-2">
          {label}
          <Switch
            aria-label={label}
            checked={questions[key]}
            onCheckedChange={onChange}
          />
        </label>
        <span className="text-muted-foreground">{hint}</span>
      </div>
    );
  });
  return (
    <details className="min-w-0">
      <summary className="cursor-pointer font-medium">
        Browser tab options
      </summary>
      <div className="mt-2 grid gap-2">{rows}</div>
    </details>
  );
}

export function MeetingPeople() {
  const meeting = useLiveValue((v) => v.meeting);
  if (!meeting?.people?.length) return null;
  return (
    <details>
      <summary className="cursor-pointer">
        Visible participants · {meeting.people.length}
      </summary>
      <ul className="mt-2 max-h-32 overflow-auto">
        {meeting.people.map((person, index) => (
          <li key={index} className="break-words">
            {[
              person.name,
              person.muted && "muted",
              person.hand && "hand raised",
              person.cameraOff && "camera off",
            ]
              .filter(Boolean)
              .join(" · ")}
          </li>
        ))}
      </ul>
    </details>
  );
}
