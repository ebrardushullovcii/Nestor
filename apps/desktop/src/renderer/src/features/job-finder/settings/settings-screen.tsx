import type { SettingsScreenProps } from "./settings-screen-props";
import {
  SettingsAiPane,
  SettingsApplyingPane,
  SettingsResumePane,
  SettingsDevicePane,
} from "./settings-panes";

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
import { useHasOpenJobFinderModal } from "../shared/navigation/job-finder-overlay-ownership";

import {
  SettingsDirtySectionsProvider,
  useSettingsDirtySections,
} from "./sections/settings-dirty-sections";
import { SettingsFooter } from "./settings-footer";
import { SettingsLayout } from "./settings-layout";
import { SettingsLeaveGuard } from "./settings-leave-guard";

import {
  cancelSettingsLanding,
  focusSettingsSection,
  settingsPaneOf,
  type SettingsPaneId,
} from "./sections/settings-section-anchor";

/** A section below another in the same pane: a hairline, never a box. */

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

export function SettingsScreen(props: SettingsScreenProps) {
  const { onResetWorkspace, onSelectPane, pane } = props;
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
          <SettingsAiPane {...props} />
        ))}
        {showPane("settings-application-defaults", () => (
          <SettingsResumePane {...props} />
        ))}
        {showPane("settings-application-authority", () => (
          <SettingsApplyingPane {...props} />
        ))}
        {showPane("settings-app-device", () => (
          <SettingsDevicePane
            settingsProps={props}
            reset={handleResetWorkspace}
          />
        ))}
      </SettingsDirtySectionsProvider>
    </SettingsLayout>
  );
}
