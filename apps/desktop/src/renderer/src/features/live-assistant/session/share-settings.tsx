import type { LiveAssistantSettings } from "@nestor/contracts";
import { Switch } from "@renderer/components/ui/switch";
import { ToggleSetting } from "../settings/setting-fields";

type Questions = LiveAssistantSettings["questions"];
type Toggle = {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (value: boolean) => void;
};
function CompactToggle({ label, hint, checked, onChange }: Toggle) {
  return (
    <div className="grid gap-1">
      <label className="flex items-center justify-between gap-2">
        {label}
        <Switch
          aria-label={label}
          checked={checked}
          onCheckedChange={onChange}
        />
      </label>
      <p className="text-muted-foreground">{hint}</p>
    </div>
  );
}
export function ShareSettings({
  questions: q,
  save,
  compact,
}: {
  questions: Questions;
  save: (patch: Partial<Questions>) => void;
  compact?: boolean;
}) {
  if (q.visuals === "manual") return null;
  const Row = compact ? CompactToggle : ToggleSetting;
  return (
    <>
      <Row
        label="Follow shared content"
        hint="During detected shares, keep up to 6 distinct views from the last 30 seconds in memory. Visual questions can send several views to AI. Off in Manual answer mode."
        checked={q.followShare}
        onChange={(followShare) => save({ followShare })}
      />
      {q.followShare && q.visuals === "automatic" ? (
        <Row
          label="Check readiness with AI"
          hint="In Automatic answer mode, send previews to the Screenshots model to check loading and select relevant views. Up to two extra requests per visual question. May use credits."
          checked={q.checkViews}
          onChange={(checkViews) => save({ checkViews })}
        />
      ) : null}
    </>
  );
}
