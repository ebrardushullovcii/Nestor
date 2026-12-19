import type { LiveAssistantSettings } from "@nestor/contracts";
import { Switch } from "@renderer/components/ui/switch";
import {
  AI_REQUESTS,
  screenPermission,
  ToggleSetting,
  type SettingTag,
} from "../settings/setting-fields";

type Questions = LiveAssistantSettings["questions"];
type Toggle = {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  /** Shown only in Settings; the compact list stays short. */
  tags?: readonly SettingTag[];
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
        hint="While they share their screen, keeps up to 6 recent views in memory so a visual question can include them. Off in Manual answer mode."
        tags={screenPermission()}
        checked={q.followShare}
        onChange={(followShare) => save({ followShare })}
      />
      {q.followShare && q.visuals === "automatic" ? (
        <Row
          label="Check readiness with AI"
          hint="Asks the Screenshots model which views have loaded and matter. Up to two extra requests per visual question."
          tags={[AI_REQUESTS]}
          checked={q.checkViews}
          onChange={(checkViews) => save({ checkViews })}
        />
      ) : null}
    </>
  );
}
