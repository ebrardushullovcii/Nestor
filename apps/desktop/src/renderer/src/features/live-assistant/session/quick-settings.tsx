import {
  LIVE_MIN_OPACITY,
  type LiveAssistantSettings,
} from "@nestor/contracts";
import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { MeetingChoice } from "../meeting/meeting-choice";
import { OpacitySlider } from "../settings/opacity-slider";
import { QuestionMode } from "./question-mode";

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Opacity({ value }: { value: number }) {
  const [failed, setFailed] = useState(false);
  const save = async (opacity: number) => {
    setFailed(false);
    await window.nestor.liveAssistant
      .updateSettings({ popup: { opacity } })
      .catch(() => setFailed(true));
  };
  return (
    <>
      <OpacitySlider
        label="Popup opacity"
        value={value}
        min={LIVE_MIN_OPACITY}
        save={save}
      />
      {failed ? (
        <p role="alert" className="text-xs text-destructive">
          Couldn’t save the opacity. Try again.
        </p>
      ) : null}
    </>
  );
}

/** What someone changes during a call; everything else is behind the last link. */
export function QuickSettings({
  settings,
  openAll,
}: {
  settings: LiveAssistantSettings;
  openAll: () => void;
}) {
  return (
    <div className="grid gap-6">
      <Group title="When they ask">
        <QuestionMode mode={settings.questions.mode} />
      </Group>
      <Group title="Meeting">
        <MeetingChoice />
      </Group>
      <Group title="Popup opacity">
        <Opacity value={settings.popup.opacity} />
      </Group>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="justify-self-start px-0 text-(length:--text-small)"
        onClick={openAll}
      >
        All settings
        <ArrowUpRight />
      </Button>
    </div>
  );
}
