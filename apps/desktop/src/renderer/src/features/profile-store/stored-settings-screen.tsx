import { useEffect, useRef, useState } from "react";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";
import { useNavigate } from "react-router-dom";
import type { DesktopBrowserState } from "@nestor/contracts";
import { ListReadError } from "@renderer/features/job-lists";
import {
  SettingsFooter,
  type SettingsSaveNote,
} from "@renderer/features/job-finder/screens/settings/settings-footer";
import { SettingsLayout } from "@renderer/features/job-finder/screens/settings/settings-layout";
import {
  SettingsScreen,
  useSettingsPane,
} from "@renderer/features/job-finder/screens/settings/settings-screen";
import { listLocalResumeTemplates } from "../../../../shared/job-finder-resume-catalog";
import { ScreenReadWarning } from "./screen-read-warning";
import { useStoredSettings } from "./use-stored-settings";

const RESUME_TEMPLATES = listLocalResumeTemplates();

interface BrowserStateCacheEntry {
  value: DesktopBrowserState;
  json: string;
}

const browserStateCacheByBridge = new WeakMap<
  object,
  BrowserStateCacheEntry
>();

function useBrowserState(): DesktopBrowserState | null {
  const [state, setState] = useState<DesktopBrowserState | null>(() => {
    const browser = window.nestor?.browser;
    return browser ? (browserStateCacheByBridge.get(browser)?.value ?? null) : null;
  });
  const shownRef = useRef(false);
  const loadedRef = useRef(false);
  useEffect(() => {
    const browser = window.nestor?.browser;
    if (!browser) return undefined;
    const stop = browser.onStateChanged((next) => {
      const json = JSON.stringify(next);
      const prev = browserStateCacheByBridge.get(browser);
      const stable = prev && prev.json === json ? prev.value : next;
      browserStateCacheByBridge.set(browser, { value: stable, json });
      if (shownRef.current)
        setState((existing) => (existing === stable ? existing : stable));
    });
    return () => {
      stop();
    };
  }, []);
  useEffectWhileKeptRouteShown(() => {
    const browser = window.nestor?.browser;
    if (!browser) return undefined;
    shownRef.current = true;
    let live = true;
    const cached = browserStateCacheByBridge.get(browser)?.value ?? null;
    if (cached) {
      setState((existing) => (existing === cached ? existing : cached));
    }
    if (!loadedRef.current) {
      void browser.getState().then(
        (next) => {
          loadedRef.current = true;
          const json = JSON.stringify(next);
          const prev = browserStateCacheByBridge.get(browser);
          const stable = prev && prev.json === json ? prev.value : next;
          browserStateCacheByBridge.set(browser, { value: stable, json });
          if (live && shownRef.current)
            setState((existing) => (existing === stable ? existing : stable));
        },
        () => undefined,
      );
    }
    return () => {
      live = false;
      shownRef.current = false;
    };
  }, []);
  return state;
}

/** How the newest of the saves that happen by themselves went. */
function useSaveNote() {
  const [note, setNote] = useState<SettingsSaveNote>(null);
  const latest = useRef(0);
  const track = async (
    save: Promise<boolean>,
    undo?: () => void,
  ): Promise<boolean> => {
    const request = ++latest.current;
    setNote({ status: "saving" });
    const saved = await save;
    // A save that failed is said beside its setting, with a way to retry.
    if (request === latest.current)
      setNote(saved ? { status: "saved", undo } : null);
    return saved;
  };
  return { note, track };
}

/**
 * Job Finder's side of the Settings popup. It owns its small read,
 * independently of Profile and every job list.
 */
export function StoredSettingsScreen() {
  const store = useStoredSettings();
  const browser = useBrowserState();
  const navigate = useNavigate();
  const { note, track } = useSaveNote();
  const { pane, selectPane } = useSettingsPane();
  if (!store.settings)
    return (
      <SettingsLayout
        footer={<SettingsFooter dirtySections={[]} />}
        onSelectPane={selectPane}
        pane={pane}
      >
        {store.error ? (
          <ListReadError
            error={store.error}
            kept={null}
            onRetry={() => void store.refresh()}
            what="Your settings"
          />
        ) : (
          <p className="text-sm text-muted-foreground" role="status">
            Loading your settings…
          </p>
        )}
      </SettingsLayout>
    );
  return (
    <SettingsScreen
      availableResumeTemplates={RESUME_TEMPLATES}
      browser={browser}
      notice={
        <ScreenReadWarning
          onRetry={() => void store.refresh()}
          readError={store.readError}
          saveError={store.error}
          what="Your settings"
        />
      }
      onResetWorkspace={async () => {
        await window.nestor.jobFinder.resetWorkspace();
        // Reset leaves nothing set up, so guided setup opens next.
        void navigate("/job-finder/profile/setup");
      }}
      onSelectPane={selectPane}
      onUpdateAppearanceTheme={(theme) =>
        track(store.updateAppearanceTheme(theme))
      }
      onUpdateAiBehavior={(input, options) =>
        track(store.updateAiBehavior(input), options?.undo)
      }
      onUpdateApplicationDefaults={(input) =>
        track(store.updateApplicationDefaults(input))
      }
      onUpdateResumeApproach={(approach) =>
        track(store.updateResumeApproach(approach))
      }
      onUpdateWorkspaceBehavior={(input) =>
        track(store.updateWorkspaceBehavior(input))
      }
      pane={pane}
      saveNote={note}
      settings={store.settings}
    />
  );
}
