import { editableShortcut } from "./shortcut-labels";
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
import { SpeechContext } from "./speech-options";
import { AnswerSettings } from "./answer-settings";
import { CaptureSettings } from "./capture-settings";
import { HotkeySettings } from "./hotkey-settings";
import { PopupSettings } from "./popup-settings";
import { QuestionSettings } from "./question-settings";
import { AutomationSettings, type AutomationKey } from "./automation";
import { Settings2 } from "lucide-react";
import {
  SettingsSection,
  TextSetting,
  type SaveSettings,
} from "./setting-fields";

const sections = [
  { value: "audio", label: "Audio", Icon: AudioLines },
  { value: "questions", label: "Questions", Icon: MessagesSquare },
  { value: "automation", label: "Automation", Icon: Settings2 },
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
  modal?: boolean;
  focus?: AutomationKey | undefined;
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
  focus,
}: SettingsProps & { save: SaveSettings }) {
  const { popup } = settings;
  switch (section) {
    case "audio":
      return (
        <>
          <CaptureSettings
            active={active}
            settings={settings}
            status={status}
            save={save}
          />
          <SettingsSection
            title="Custom spellings"
            detail="Applies locally to future transcript text, including names and technical terms. Use one correction per line."
          >
            <TextSetting
              multiline
              label="Heard = preferred spelling"
              placeholder={"kube control = kubectl\npost gres = PostgreSQL"}
              value={settings.interviewTools.vocabulary}
              onSave={(vocabulary) => save({ interviewTools: { vocabulary } })}
            />
          </SettingsSection>
        </>
      );
    case "questions":
      return <QuestionSettings settings={settings} save={save} />;
    case "automation":
      return (
        <AutomationSettings settings={settings} save={save} focus={focus} />
      );
    case "model":
      return (
        <>
          <AnswerSettings settings={settings} status={status} save={save} />
          <SpeechContext settings={settings} save={save} />
        </>
      );
    case "shortcuts":
      return (
        <SettingsSection
          title="Keyboard shortcuts"
          detail={
            "Shortcuts work during calls. Type a combination like " +
            editableShortcut("Alt+Shift+A") +
            " or clear a field to turn it off."
          }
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
  const status =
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
    ) : null;
  const navigation = <SettingsNavigation {...props} />;
  const content = (
    <>
      {state === "error" ? (
        <p role="alert" className="text-sm text-destructive">
          Couldn’t save this setting. The previous value is still in use.
        </p>
      ) : null}
      <SettingsGroup key={props.section} {...props} save={save} />
    </>
  );
  const hint = "Choices save immediately. Text saves when you leave the field.";
  if (props.modal)
    return (
      <div className="call-settings-layout">
        {navigation}
        <div className="flex min-h-0 min-w-0 flex-col">
          <div
            className="screen-scroll-area min-h-0 flex-1 overflow-y-auto"
            data-scroll-gutter="none"
            key={props.section}
          >
            {content}
          </div>
          <div className="flex min-h-10 shrink-0 items-center justify-between gap-2 border-t border-(--border) px-5 py-2 text-xs text-muted-foreground">
            {hint}
            {status}
          </div>
        </div>
      </div>
    );
  return (
    <div className="screen-scroll-area min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div className="mx-auto grid max-w-472 min-w-0 gap-3">
        <PageHeader title="Settings" description={hint} actions={status} />
        {navigation}
        {content}
      </div>
    </div>
  );
}

function SettingsNavigation(
  props: Pick<SettingsProps, "section" | "select" | "modal">,
) {
  return (
    <nav
      aria-label="Settings sections"
      className={
        props.modal
          ? "call-settings-nav"
          : "sticky top-0 z-20 overflow-x-auto border-b border-(--surface-panel-border) bg-background"
      }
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
  );
}
