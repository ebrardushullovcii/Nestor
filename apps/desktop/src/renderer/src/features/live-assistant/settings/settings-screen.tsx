import type {
  LiveAssistantSettings,
  LiveAssistantSettingsPatch,
  LiveAssistantStatus,
} from "@nestor/contracts";
import {
  AudioLines,
  MessagesSquare,
  Brain,
  Keyboard,
  PanelsTopLeft,
  Check,
} from "lucide-react";
import { useRef, useState } from "react";
import { PageHeader } from "@renderer/components/page-header";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { AnswerSettings } from "./answer-settings";
import { CaptureSettings } from "./capture-settings";
import { HotkeySettings } from "./hotkey-settings";
import { QuestionSettings } from "./question-settings";
import { SummaryOption } from "./speech-options";
import {
  SettingsSection,
  ToggleSetting,
  type SaveSettings,
} from "./setting-fields";

const sections = [
  { value: "audio", label: "Audio", Icon: AudioLines },
  { value: "questions", label: "Questions", Icon: MessagesSquare },
  { value: "model", label: "AI model", Icon: Brain },
  { value: "shortcuts", label: "Shortcuts", Icon: Keyboard },
  { value: "popup", label: "Popup", Icon: PanelsTopLeft },
] as const;
const groups = sections.map(({ value, label, Icon }) => ({
  value,
  label: (
    <>
      <Icon />
      {label}
    </>
  ),
}));
export type SettingsSectionId = (typeof groups)[number]["value"];
interface SettingsProps {
  active: boolean;
  settings: LiveAssistantSettings;
  status: LiveAssistantStatus;
  section: SettingsSectionId;
  select: (section: SettingsSectionId) => void;
}

function SettingsGroup({
  settings,
  status,
  section,
  active,
  save,
}: SettingsProps & { save: SaveSettings }) {
  const { popup } = settings;
  switch (section) {
    case "audio":
      return (
        <CaptureSettings
          active={active}
          settings={settings}
          status={status}
          save={save}
        />
      );
    case "questions":
      return (
        <>
          <QuestionSettings settings={settings} save={save} />
          <SettingsSection title="Meeting notes">
            <SummaryOption checked={settings.autoSummary} save={save} />
          </SettingsSection>
        </>
      );
    case "model":
      return <AnswerSettings settings={settings} status={status} save={save} />;
    case "shortcuts":
      return (
        <SettingsSection
          title="Keyboard shortcuts"
          detail="Shortcuts work during calls. Type a combination like Alt+Shift+A or clear a field to turn it off."
        >
          <HotkeySettings
            hotkeys={settings.hotkeys}
            conflicts={status.hotkeyConflicts}
            onSave={(hotkeys) => save({ hotkeys })}
          />
        </SettingsSection>
      );
    case "popup":
      return <PopupSettings popup={popup} save={save} />;
  }
}
function PopupSettings({
  popup,
  save,
}: {
  popup: LiveAssistantSettings["popup"];
  save: SaveSettings;
}) {
  return (
    <SettingsSection
      title="Call popups"
      detail="The live popup follows new answers. Use Pin to keep a fixed copy of an answer, brief or list of roles. Drag the header to move a window and its edges to resize it."
    >
      <ToggleSetting
        label="Show the live popup when a call starts"
        checked={popup.showOnStart}
        onChange={(showOnStart) => save({ popup: { showOnStart } })}
      />
      <ToggleSetting
        label="Group new pins in one window"
        hint="Drag notes to reorder them. Open any note in its own window to move it freely. Existing notes stay where they are."
        checked={popup.groupPins}
        onChange={(groupPins) => save({ popup: { groupPins } })}
      />
      <ToggleSetting
        label="Keep pins after the call"
        hint="Pinned windows stay open until you close them or close Nestor."
        checked={popup.keepPinsAfterCall}
        onChange={(keepPinsAfterCall) => save({ popup: { keepPinsAfterCall } })}
      />
      <ToggleSetting
        label="Keep all popups on top"
        checked={popup.alwaysOnTop}
        onChange={(alwaysOnTop) => save({ popup: { alwaysOnTop } })}
      />
      <ToggleSetting
        label="Request screen sharing protection"
        hint="Applies to Live Assistant and its popups. Some Mac sharing tools can still capture them. Share a single meeting or work window and check the preview."
        checked={popup.hideFromScreenShare}
        onChange={(hideFromScreenShare) =>
          save({ popup: { hideFromScreenShare } })
        }
      />
    </SettingsSection>
  );
}

export function SettingsScreen(props: SettingsProps) {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const latest = useRef(0);
  const save = async (patch: LiveAssistantSettingsPatch) => {
    const request = ++latest.current;
    setState("saving");
    try {
      await window.nestor.liveAssistant.updateSettings(patch);
      if (request === latest.current) setState("saved");
    } catch {
      if (request === latest.current) setState("error");
    }
  };
  return (
    <div className="screen-scroll-area min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div className="mx-auto grid max-w-472 min-w-0 gap-3">
        <PageHeader
          title="Settings"
          description="Choices save immediately. Text saves when you leave the field."
          actions={
            state === "saved" ? (
              <span
                className="flex items-center gap-1 text-sm text-foreground-soft"
                role="status"
              >
                <Check className="size-4 text-primary" />
                Saved
              </span>
            ) : state === "saving" ? (
              <span role="status" className="text-sm">
                Saving…
              </span>
            ) : null
          }
        />
        <nav
          aria-label="Settings sections"
          className="sticky top-0 z-20 overflow-x-auto border-b border-(--surface-panel-border) bg-background"
        >
          <SegmentedControl
            label="Settings sections"
            variant="tabs"
            size="field"
            options={groups}
            value={props.section}
            onValueChange={props.select}
            className="min-w-max border-b-0"
            segmentClassName="gap-1.5 [&_svg]:size-4"
          />
        </nav>
        {state === "error" ? (
          <p role="alert" className="text-sm text-destructive">
            Couldn’t save this setting. The previous value is still in use.
          </p>
        ) : null}
        <SettingsGroup key={props.section} {...props} save={save} />
      </div>
    </div>
  );
}
