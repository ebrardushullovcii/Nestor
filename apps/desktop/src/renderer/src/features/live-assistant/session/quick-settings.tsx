import {
  LIVE_MIN_OPACITY,
  LIVE_TEXT_SIZE,
  type LiveAssistantSettings,
} from "@nestor/contracts";
import { useState, type ComponentProps, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { MeetingChoice } from "../meeting/meeting-choice";
import { UsedInCall } from "../prep/used-in-call";
import { PercentSlider } from "../settings/percent-slider";
import { QuestionMode } from "./question-mode";

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  );
}

/** One of the popup's looks, saved while it is dragged. */
function PopupLook(
  props: Omit<ComponentProps<typeof PercentSlider>, "save"> & {
    look: "opacity" | "textSize";
  },
) {
  const { look, ...slider } = props;
  const [failed, setFailed] = useState(false);
  const save = async (percent: number) => {
    setFailed(false);
    await window.nestor.liveAssistant
      .updateSettings({ popup: { [look]: percent } })
      .catch(() => setFailed(true));
  };
  return (
    <Group title={slider.label}>
      <PercentSlider {...slider} save={save} />
      {failed ? (
        <p role="alert" className="text-xs text-destructive">
          Couldn’t save it. Try again.
        </p>
      ) : null}
    </Group>
  );
}

/** What someone changes during a call; everything else is behind the last link. */
export function QuickSettings({
  settings,
  layout,
  openAll,
}: {
  settings: LiveAssistantSettings;
  /** In the popup: how it stands on the screen. */
  layout?: ReactNode;
  openAll: () => void;
}) {
  return (
    <div className="grid gap-6">
      <Group title="When they ask">
        <QuestionMode mode={settings.questions.mode} />
      </Group>
      <Group title="Choose what Nestor uses">
        <UsedInCall />
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          Changes count from the next answer.
        </p>
      </Group>
      <Group title="Meeting">
        <MeetingChoice />
      </Group>
      <PopupLook
        look="opacity"
        label="Popup opacity"
        value={settings.popup.opacity}
        min={LIVE_MIN_OPACITY}
      />
      <PopupLook
        look="textSize"
        label="Popup text size"
        value={settings.popup.textSize}
        {...LIVE_TEXT_SIZE}
      />
      {layout ? <Group title="Popup layout">{layout}</Group> : null}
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
