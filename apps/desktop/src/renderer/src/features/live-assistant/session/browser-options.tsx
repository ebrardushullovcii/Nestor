import type { LiveAssistantSettings } from "@nestor/contracts";
import { needs, ToggleSetting } from "../settings/setting-fields";
import { useLiveValue } from "../state/live-store";
import { Switch } from "@renderer/components/ui/switch";

type Questions = LiveAssistantSettings["questions"];
const browser = [needs("paired browser")];
const controls = [
  [
    "participants",
    "Show visible participants",
    "Lists who is visible in the meeting, with mute, camera and raised-hand signs. May miss people.",
  ],
  [
    "meetingChat",
    "Use meeting chat",
    "Shows up to three recent chat messages so you can add one to your draft.",
  ],
  [
    "cropPresentation",
    "Capture presentation only",
    "Screenshots only the shared presentation, and skips the screenshot if its edges are unclear.",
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
          tags={browser}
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
  if (!compact) return rows;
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
