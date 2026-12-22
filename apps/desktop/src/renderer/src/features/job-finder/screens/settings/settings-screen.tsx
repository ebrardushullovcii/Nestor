import type {
  AppearanceTheme,
  DesktopBrowserState,
  JobFinderSettings,
  ResumeApproach,
  ResumeTemplateDefinition,
  UpdateAiBehaviorInput,
  UpdateApplicationDefaultsInput,
  UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useLocation } from "react-router-dom";
import { useHasOpenJobFinderModal } from "../../lib/job-finder-overlay-ownership";
import { SettingsAiBehaviorSection } from "./settings-ai-behavior-section";
import { SettingsAiProviderSection } from "./settings-ai-provider-section";
import { SettingsAppDeviceSection } from "./settings-app-device-section";
import { SettingsApplicationDefaultsSection } from "./settings-application-defaults-section";
import { SettingsApplyModeSection } from "./settings-apply-mode-section";
import { SettingsApplyingWritingSection } from "./settings-applying-writing-section";
import {
  SettingsDirtySectionsProvider,
  useSettingsDirtySections,
} from "./settings-dirty-sections";
import { SettingsFooter, type SettingsSaveNote } from "./settings-footer";
import { SettingsLayout } from "./settings-layout";
import { SettingsLeaveGuard } from "./settings-leave-guard";
import { SettingsRuntimeSummary } from "./settings-runtime-summary";
import {
  cancelSettingsLanding,
  focusSettingsSection,
  settingsPaneOf,
  type SettingsPaneId,
} from "./settings-section-anchor";
import { SettingsSectionHeading } from "./settings-section-heading";
import { SettingsSupportControls } from "./settings-support-controls";
import { SettingsWorkspaceControls } from "./settings-workspace-controls";
import { WorkflowPresetPicker } from "./workflow-preset-picker";

/** A section below another in the same pane: a hairline, never a box. */
const NEXT_SECTION_CLASS =
  "mt-5 min-w-0 border-t border-(--border) pt-5 outline-none";

/**
 * Which pane is open. A link into Settings names a place by its hash; the
 * pane that holds it opens with it, and again when the same link repeats.
 */
export function useSettingsPane() {
  const { hash, key } = useLocation();
  const linked = settingsPaneOf(hash.slice(1));
  const [pane, selectPane] = useState<SettingsPaneId>(
    linked ?? "settings-ai-behavior",
  );
  // Both parts: an address edited by hand changes its hash and keeps its key.
  const request = key + hash;
  const [answered, answer] = useState(request);
  if (answered !== request) {
    answer(request);
    if (linked) selectPane(linked);
  }
  return { pane, selectPane };
}

/**
 * Confirmations raised from Settings (unsaved changes, closing the window,
 * deleting everything) are Job Finder's own modals, which sit on a lower
 * layer than the popup. While one is open the popup steps down to it, and
 * the confirmation, added to the page later, draws on top.
 */
function useStepUnderConfirmations(inside: RefObject<HTMLElement | null>) {
  const confirming = useHasOpenJobFinderModal();
  useLayoutEffect(() => {
    const scrim = inside.current?.closest<HTMLElement>(
      '[data-slot="dialog"]',
    )?.parentElement;
    if (scrim) scrim.style.zIndex = confirming ? "50" : "";
  }, [confirming, inside]);
}

export function SettingsScreen(props: {
  availableResumeTemplates: readonly ResumeTemplateDefinition[];
  browser: DesktopBrowserState | null;
  /** Above the open pane: a read or save the store could not do. */
  notice?: ReactNode;
  onResetWorkspace: () => void | Promise<boolean | void>;
  onSelectPane: (pane: SettingsPaneId) => void;
  // Scoped saves resolve false when the save did not commit; sections treat
  // that as a failure instead of showing a local saved message.
  onUpdateAppearanceTheme: (
    theme: AppearanceTheme,
  ) => Promise<boolean | void> | void;
  onUpdateAiBehavior: (
    input: UpdateAiBehaviorInput,
    options?: { undo?: () => void },
  ) => Promise<boolean | void> | void;
  onUpdateApplicationDefaults: (
    input: UpdateApplicationDefaultsInput,
  ) => Promise<boolean | void> | void;
  /** The resume level for newly shortlisted jobs, saved at once. */
  onUpdateResumeApproach?: (
    approach: ResumeApproach,
  ) => Promise<boolean | void> | void;
  onUpdateWorkspaceBehavior: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
  pane: SettingsPaneId;
  saveNote?: SettingsSaveNote;
  settings: JobFinderSettings;
}) {
  const {
    onResetWorkspace,
    onSelectPane,
    onUpdateAiBehavior,
    onUpdateApplicationDefaults,
    onUpdateResumeApproach,
    onUpdateWorkspaceBehavior,
    pane,
    settings,
  } = props;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const { hash, key } = useLocation();
  const { dirtySections, registry } = useSettingsDirtySections();
  const [isResettingWorkspace, setIsResettingWorkspace] = useState(false);
  useStepUnderConfirmations(scrollerRef);

  // Where to land in the pane that just opened. A new object each time, so
  // asking for the same place twice lands there twice.
  const [landing, landOn] = useState<{ anchorId: string } | null>(null);
  useLayoutEffect(() => {
    if (hash) landOn({ anchorId: hash.slice(1) });
  }, [hash, key]);
  useLayoutEffect(() => {
    if (landing) focusSettingsSection(landing.anchorId);
  }, [landing]);

  const openPane = (next: SettingsPaneId) => {
    cancelSettingsLanding();
    onSelectPane(next);
  };
  const review = useCallback(
    (anchorId: string) => {
      const owner = settingsPaneOf(anchorId);
      if (owner) onSelectPane(owner);
      landOn({ anchorId });
    },
    [onSelectPane],
  );
  // Another pane starts at its top; a link or Review then lands inside it.
  const shownPane = useRef(pane);
  useLayoutEffect(() => {
    if (shownPane.current === pane) return;
    shownPane.current = pane;
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
  }, [pane]);

  const dirtyPanes = useMemo(
    () => new Set(dirtySections.map((entry) => settingsPaneOf(entry.anchorId))),
    [dirtySections],
  );
  // A pane stays mounted once opened, so moving between them never drops an
  // unsaved edit or a save to retry. The two with typed edits and slow reads
  // are ready from the start.
  const opened = useRef(
    new Set<SettingsPaneId>(["settings-ai-behavior", "settings-app-device"]),
  );
  opened.current.add(pane);
  const showPane = (id: SettingsPaneId, content: () => ReactNode) =>
    opened.current.has(id) ? <div hidden={pane !== id}>{content()}</div> : null;

  const handleResetWorkspace = async () => {
    setIsResettingWorkspace(true);
    try {
      const result = await onResetWorkspace();
      if (result === false) setIsResettingWorkspace(false);
      return result;
    } catch (error) {
      setIsResettingWorkspace(false);
      throw error;
    }
  };

  return (
    <SettingsLayout
      dirtyPanes={dirtyPanes}
      footer={
        <SettingsFooter
          dirtySections={dirtySections}
          onReview={review}
          saveNote={props.saveNote ?? null}
        />
      }
      onSelectPane={openPane}
      pane={pane}
      scrollerRef={scrollerRef}
    >
      <SettingsLeaveGuard
        bypass={isResettingWorkspace}
        dirtySections={dirtySections}
      />
      {props.notice}
      <SettingsDirtySectionsProvider registry={registry}>
        {showPane("settings-ai-behavior", () => (
          <section
            aria-label="AI behavior"
            className="min-w-0 outline-none"
            id="settings-ai-behavior"
            tabIndex={-1}
          >
            <SettingsAiProviderSection />
            <SettingsAiBehaviorSection
              onUpdateAiBehavior={onUpdateAiBehavior}
              settings={settings}
            />
          </section>
        ))}
        {showPane("settings-application-defaults", () => (
          <section
            aria-labelledby="settings-application-defaults-heading"
            className="min-w-0 outline-none"
            id="settings-application-defaults"
            tabIndex={-1}
          >
            <SettingsApplicationDefaultsSection
              availableResumeTemplates={props.availableResumeTemplates}
              headingId="settings-application-defaults-heading"
              onUpdateApplicationDefaults={onUpdateApplicationDefaults}
              {...(onUpdateResumeApproach ? { onUpdateResumeApproach } : {})}
              onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
              settings={settings}
            />
          </section>
        ))}
        {showPane("settings-application-authority", () => (
          <section
            aria-labelledby="settings-application-authority-heading"
            className="min-w-0 outline-none"
            id="settings-application-authority"
            tabIndex={-1}
          >
            <SettingsApplyModeSection
              salaryDisclosure={settings.salaryDisclosure ?? "pause_for_user"}
              onSaveSalaryDisclosure={async (salaryDisclosure) => {
                const saved = await onUpdateApplicationDefaults({
                  salaryDisclosure,
                });
                if (saved === false)
                  throw new Error("Your pay choice did not save.");
              }}
              convertSalaryCurrency={settings.convertSalaryCurrency !== false}
              onSaveConvertSalaryCurrency={async (convertSalaryCurrency) => {
                const saved = await onUpdateApplicationDefaults({
                  convertSalaryCurrency,
                });
                if (saved === false)
                  throw new Error(
                    "Your currency conversion choice did not save.",
                  );
              }}
              headingId="settings-application-authority-heading"
              mode={
                settings.applicationAutomationMode ?? "confirm_before_submit"
              }
              topSlot={
                <WorkflowPresetPicker
                  onUpdateAiBehavior={onUpdateAiBehavior}
                  onUpdateApplicationDefaults={onUpdateApplicationDefaults}
                  onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
                  settings={settings}
                  surface="settings"
                />
              }
              onSave={async (input) => {
                const saved = await onUpdateApplicationDefaults({
                  applicationAutomationMode: input.mode,
                });
                if (saved === false) {
                  throw new Error("The application mode did not save.");
                }
              }}
            >
              <SettingsApplyingWritingSection
                onUpdateAiBehavior={onUpdateAiBehavior}
                settings={settings}
              />
            </SettingsApplyModeSection>
          </section>
        ))}
        {showPane("settings-app-device", () => (
          <>
            <section
              aria-labelledby="settings-app-device-heading"
              className="min-w-0 outline-none"
              id="settings-app-device"
              tabIndex={-1}
            >
              <SettingsAppDeviceSection
                headingId="settings-app-device-heading"
                onUpdateAppearanceTheme={props.onUpdateAppearanceTheme}
                onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
                settings={settings}
              />
            </section>
            <section
              aria-labelledby="settings-diagnostics-heading"
              className={NEXT_SECTION_CLASS}
              id="settings-diagnostics"
              tabIndex={-1}
            >
              <div className="grid min-w-0 gap-4">
                <SettingsSectionHeading
                  description="What's running right now, and a report to send if something goes wrong."
                  id="settings-diagnostics-heading"
                  title="Diagnostics"
                />
                <div className="grid min-w-0">
                  <SettingsRuntimeSummary
                    browser={props.browser}
                    settings={settings}
                  />
                  <SettingsSupportControls />
                </div>
              </div>
            </section>
            <section
              aria-labelledby="settings-danger-zone-heading"
              className={NEXT_SECTION_CLASS}
              id="settings-danger-zone"
              tabIndex={-1}
            >
              <div className="grid min-w-0 gap-4">
                <SettingsSectionHeading
                  description="Your workspace and resume stay on this device until you choose to reset them."
                  id="settings-danger-zone-heading"
                  title="Delete everything"
                />
                <SettingsWorkspaceControls
                  onResetWorkspace={handleResetWorkspace}
                />
              </div>
            </section>
          </>
        ))}
      </SettingsDirtySectionsProvider>
    </SettingsLayout>
  );
}
