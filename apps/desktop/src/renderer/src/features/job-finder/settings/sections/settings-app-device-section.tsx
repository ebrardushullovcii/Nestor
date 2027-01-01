import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  collapsesSideMenuWithAssistant,
  type AppearanceTheme,
  type JobFinderSettings,
  type UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { SegmentedControl } from "@renderer/components/ui/segmented-control";
import { isMacPlatform } from "@renderer/components/workspace/platform";
import { ToggleField } from "../../shared/fields/toggle-field";
import {
  applyAppearancePreference,
  getSystemPrefersDark,
} from "@renderer/lib/theme";
import { useRegisterSettingsDirtySection } from "./settings-dirty-sections";
import { SettingsSectionHeading } from "./settings-section-heading";
import { SettingsSectionSaveControl } from "./settings-section-save-control";
import { SettingsRow } from "@renderer/components/settings-row";
import { SettingsMenuBarIcon } from "./settings-menu-bar-icon";
import { SettingsExternalBrowserSection } from "../browser/settings-external-browser-section";
import { SettingsSpeedControl } from "../workflow/settings-speed-control";
import {
  hasOutstandingSectionChanges,
  useSettingsSectionSave,
} from "./settings-section-save";

const appearanceThemeOptions: ReadonlyArray<{
  label: string;
  value: AppearanceTheme;
}> = [
  { label: "System", value: "system" },
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
];

const TEXT_SCALE_STORAGE_KEY = "nestor.job-finder.text-scale-percent.v1";
const TEXT_SCALE_MIN = 80;
const TEXT_SCALE_MAX = 150;
const TEXT_SCALE_STEP = 10;

function readInitialTextScalePercent(): number {
  if (typeof window === "undefined") return 100;
  try {
    const raw = window.localStorage.getItem(TEXT_SCALE_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (
        Number.isFinite(parsed) &&
        parsed >= TEXT_SCALE_MIN &&
        parsed <= TEXT_SCALE_MAX
      ) {
        return Math.round(parsed / TEXT_SCALE_STEP) * TEXT_SCALE_STEP;
      }
    }
  } catch {
    // Ignore restricted storage environments.
  }
  const computed = Number.parseFloat(
    window.getComputedStyle(document.documentElement).fontSize,
  );
  if (Number.isFinite(computed) && computed > 0) {
    const pct = Math.round((computed / 16) * 100);
    if (pct >= TEXT_SCALE_MIN && pct <= TEXT_SCALE_MAX) return pct;
  }
  return 100;
}

function applyTextScalePercent(percent: number): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.fontSize =
    percent === 100 ? "" : `${percent}%`;
  try {
    if (percent === 100) {
      window.localStorage.removeItem(TEXT_SCALE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(TEXT_SCALE_STORAGE_KEY, String(percent));
    }
  } catch {
    // Ignore restricted storage environments.
  }
}

function zoomModifier(): string {
  return typeof navigator !== "undefined" && /mac/i.test(navigator.platform)
    ? "⌘"
    : "Ctrl";
}

function zoomKeysSentence(): string {
  const mod = zoomModifier();
  return `Click − or + here, or press ${mod} =, ${mod} −, and ${mod} 0.`;
}

interface SettingsAppDeviceSectionProps {
  headingId: string;
  onUpdateAppearanceTheme: (
    theme: AppearanceTheme,
  ) => Promise<boolean | void> | void;
  /** Saves the side menu choice independently of the theme. */
  onUpdateWorkspaceBehavior?: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
  settings: JobFinderSettings;
}

function useTextSize() {
  const [textScalePercent, setTextScalePercent] = useState<number>(() =>
    readInitialTextScalePercent(),
  );

  useEffect(() => {
    if (textScalePercent !== 100) {
      applyTextScalePercent(textScalePercent);
    }
  }, [textScalePercent]);

  const stepTextScale = (delta: number) => {
    setTextScalePercent((current) => {
      const next = Math.min(
        TEXT_SCALE_MAX,
        Math.max(TEXT_SCALE_MIN, current + delta),
      );
      applyTextScalePercent(next);
      return next;
    });
  };

  const resetTextScale = () => {
    setTextScalePercent(100);
    applyTextScalePercent(100);
  };

  return { textScalePercent, stepTextScale, resetTextScale };
}

function TextSizeRow({ size }: { size: ReturnType<typeof useTextSize> }) {
  const { textScalePercent, stepTextScale, resetTextScale } = size;
  return (
    <SettingsRow
      control={
        <div
          aria-label="Text size"
          className="flex items-center gap-1.5"
          data-settings-text-size-controls
          role="group"
        >
          <Button
            aria-label="Decrease text size"
            disabled={textScalePercent <= TEXT_SCALE_MIN}
            onClick={() => stepTextScale(-TEXT_SCALE_STEP)}
            size="sm"
            title={`Smaller text (${zoomModifier()} −)`}
            type="button"
            variant="soft"
          >
            −
          </Button>
          <Button
            aria-label={`Reset text size to 100% (currently ${textScalePercent}%)`}
            className="min-w-15 tabular-nums"
            onClick={resetTextScale}
            size="sm"
            title={`Reset text size (${zoomModifier()} 0)`}
            type="button"
            variant="soft"
          >
            {textScalePercent}%
          </Button>
          <Button
            aria-label="Increase text size"
            disabled={textScalePercent >= TEXT_SCALE_MAX}
            onClick={() => stepTextScale(TEXT_SCALE_STEP)}
            size="sm"
            title={`Larger text (${zoomModifier()} +)`}
            type="button"
            variant="soft"
          >
            +
          </Button>
        </div>
      }
      description={
        // The window has no menu bar on Windows, so the keys are named
        // rather than a View menu nobody can open.
        <>{zoomKeysSentence()} Nestor keeps the size you pick.</>
      }
      label="Text size"
    />
  );
}

function useAppearanceSettings({
  settings,
  onUpdateAppearanceTheme,
  onUpdateWorkspaceBehavior,
}: SettingsAppDeviceSectionProps) {
  const [selectedTheme, setSelectedTheme] = useState<AppearanceTheme>(
    settings.appearanceTheme,
  );
  const { resetSectionSave, runSectionSave, saveState } =
    useSettingsSectionSave();

  const savedCollapseSideMenu = collapsesSideMenuWithAssistant(settings);
  const [draftCollapseSideMenu, setDraftCollapseSideMenu] = useState(
    savedCollapseSideMenu,
  );
  const textSize = useTextSize();
  useEffect(() => {
    setSelectedTheme(settings.appearanceTheme);
  }, [settings.appearanceTheme]);

  useEffect(() => {
    setDraftCollapseSideMenu(savedCollapseSideMenu);
  }, [savedCollapseSideMenu]);

  const isSavePending = saveState.status === "saving";
  const themeChanged = selectedTheme !== settings.appearanceTheme;
  const hasUnsavedChanges = themeChanged;
  const [sideMenuSaveFailed, setSideMenuSaveFailed] = useState(false);

  // Picking a theme used to change nothing on screen until the user found and
  // pressed Save and an IPC round trip finished, so the interval between the
  // click and any evidence of it read as a dead control. The preview is
  // applied on click and Save stays the persistence commit.
  const savedThemeRef = useRef(settings.appearanceTheme);
  savedThemeRef.current = settings.appearanceTheme;
  const selectedThemeRef = useRef(selectedTheme);
  selectedThemeRef.current = selectedTheme;

  const revertThemePreview = useCallback(() => {
    applyAppearancePreference(savedThemeRef.current, getSystemPrefersDark());
  }, []);

  // Leaving Settings without saving must not leave the app wearing a theme
  // that was never persisted.
  useEffect(
    () => () => {
      if (selectedThemeRef.current !== savedThemeRef.current) {
        applyAppearancePreference(
          savedThemeRef.current,
          getSystemPrefersDark(),
        );
      }
    },
    [],
  );

  const saveTheme = (theme: AppearanceTheme): Promise<boolean> =>
    runSectionSave({
      execute: async () => {
        try {
          const saved = await onUpdateAppearanceTheme(theme);
          if (saved === false) {
            // The persisted theme is still the old one; showing the new one
            // would be the app lying about what it stored.
            revertThemePreview();
          }
          return saved;
        } catch (error) {
          revertThemePreview();
          throw error;
        }
      },
      failedMessage:
        "Appearance was not saved. Retry before leaving this page.",
      savedMessage: "Appearance saved.",
    });
  // A theme is one click: it shows and saves at once, like the switch below.
  // Picking one used to wait for a separate Save appearance press.
  const updateSelectedTheme = (theme: AppearanceTheme) => {
    if (isSavePending) {
      return;
    }
    setSelectedTheme(theme);
    applyAppearancePreference(theme, getSystemPrefersDark());
    resetSectionSave();
    if (theme !== settings.appearanceTheme) void saveTheme(theme);
  };
  // A switch acts when flipped: this layout choice saves at once instead of
  // waiting for Save appearance, and goes back if the save fails.
  const updateCollapseSideMenu = (checked: boolean) => {
    setDraftCollapseSideMenu(checked);
    setSideMenuSaveFailed(false);
    const revert = () => {
      setDraftCollapseSideMenu(!checked);
      setSideMenuSaveFailed(true);
    };
    try {
      void Promise.resolve(
        onUpdateWorkspaceBehavior?.({
          collapseSideMenuWithAssistant: checked,
        }),
      ).then((saved) => {
        if (saved === false) revert();
      }, revert);
    } catch {
      revert();
    }
  };
  // Retry after a failed save.
  const saveAppearanceTheme = (): Promise<boolean> => {
    if (!hasUnsavedChanges || isSavePending) {
      return Promise.resolve(true);
    }
    return saveTheme(selectedTheme);
  };

  useRegisterSettingsDirtySection({
    anchorId: "settings-app-device",
    isDirty: hasOutstandingSectionChanges(hasUnsavedChanges, saveState),
    isSaving: isSavePending,
    label: "App & device",
    onSave: saveAppearanceTheme,
    order: 0,
    saveLabel: "Save appearance",
  });

  return {
    hasUnsavedChanges,
    isSavePending,
    selectedTheme,
    saveState,
    saveAppearanceTheme,
    updateSelectedTheme,
    draftCollapseSideMenu,
    sideMenuSaveFailed,
    updateCollapseSideMenu,
    textSize,
  };
}

export function SettingsAppDeviceSection({
  headingId,
  onUpdateAppearanceTheme,
  onUpdateWorkspaceBehavior,
  settings,
}: SettingsAppDeviceSectionProps) {
  const appearanceHeadingId = useId();
  const {
    hasUnsavedChanges,
    isSavePending,
    selectedTheme,
    saveState,
    saveAppearanceTheme,
    updateSelectedTheme,
    draftCollapseSideMenu,
    sideMenuSaveFailed,
    updateCollapseSideMenu,
    textSize,
  } = useAppearanceSettings({
    headingId,
    settings,
    onUpdateAppearanceTheme,
    ...(onUpdateWorkspaceBehavior ? { onUpdateWorkspaceBehavior } : {}),
  });
  return (
    <section className="grid min-w-0 content-start gap-4">
      <SettingsSectionHeading
        description="How Nestor looks, how much it does at once on this computer, and which browser it applies in."
        id={headingId}
        title="App & device"
      >
        <SettingsSectionSaveControl
          hasUnsavedChanges={hasUnsavedChanges}
          onSave={() => void saveAppearanceTheme()}
          saveState={saveState}
          subject="appearance"
        />
      </SettingsSectionHeading>

      <div className="grid min-w-0">
        {/* The shared segmented control: a sunken track and a raised thumb
            with a 3:1 edge. Each segment stays an ordinary button with
            `aria-pressed`, so assistive technology and UI automation both
            address it by its visible name and pressed state. */}
        <SettingsRow
          control={
            <SegmentedControl<AppearanceTheme>
              aria-labelledby={appearanceHeadingId}
              data-settings-appearance-theme-group
              label="Appearance"
              onValueChange={updateSelectedTheme}
              options={appearanceThemeOptions.map((option) => ({
                ...option,
                disabled: isSavePending,
              }))}
              size="field"
              value={selectedTheme}
            />
          }
          description="Follow your system's light or dark mode, or pick one."
          label="Appearance"
          labelId={appearanceHeadingId}
        />
        <TextSizeRow size={textSize} />
        {onUpdateWorkspaceBehavior ? (
          <ToggleField
            checked={draftCollapseSideMenu}
            description="Show only icons while the assistant is open. Restore the menu when it closes."
            {...(sideMenuSaveFailed
              ? { hint: "That change was not saved. Try the switch again." }
              : {})}
            label="Collapse the side menu while the assistant is open"
            onCheckedChange={updateCollapseSideMenu}
          />
        ) : null}
        {onUpdateWorkspaceBehavior && isMacPlatform() ? (
          <SettingsMenuBarIcon
            onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
            settings={settings}
          />
        ) : null}
        {onUpdateWorkspaceBehavior ? (
          <SettingsSpeedControl
            onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
            settings={settings}
          />
        ) : null}
        {onUpdateWorkspaceBehavior ? (
          <SettingsExternalBrowserSection
            onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
            settings={settings}
          />
        ) : null}
      </div>
    </section>
  );
}
