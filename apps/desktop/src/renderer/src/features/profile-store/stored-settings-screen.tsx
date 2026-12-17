import { useEffect, useRef, useState } from "react";
import { FormSectionsSkeleton } from "@renderer/features/job-finder/components/route-skeleton";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";
import { useNavigate } from "react-router-dom";
import type { DesktopBrowserState } from "@nestor/contracts";
import { ListReadError } from "@renderer/features/job-lists";
import { useToast } from "@renderer/components/ui/toast";
import { PageHeaderStack } from "@renderer/features/job-finder/components/page-header";
import {
  SETTINGS_PAGE_DESCRIPTION,
  SettingsScreen,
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

/** Settings owns its small read, independently of Profile and every job list. */
export function StoredSettingsScreen() {
  const store = useStoredSettings();
  const browser = useBrowserState();
  const navigate = useNavigate();
  const { showToast } = useToast();
  if (!store.settings)
    return (
      <section aria-label="Settings">
        <PageHeaderStack
          title="Settings"
          description={SETTINGS_PAGE_DESCRIPTION}
        />
        {store.error ? (
          <div className="grid place-items-center p-10">
            <ListReadError
              error={store.error}
              kept={null}
              onRetry={() => void store.refresh()}
              what="Your settings"
            />
          </div>
        ) : (
          <>
            <p className="sr-only" role="status">
              Loading your settings…
            </p>
            <FormSectionsSkeleton tabs={4} />
          </>
        )}
      </section>
    );
  return (
    <>
      <ScreenReadWarning
        onRetry={() => void store.refresh()}
        readError={store.readError}
        saveError={store.error}
        what="Your settings"
      />
      <SettingsScreen
        availableResumeTemplates={RESUME_TEMPLATES}
        browser={browser}
        onResetWorkspace={async () => {
          await window.nestor.jobFinder.resetWorkspace();
          // Reset leaves nothing set up, so guided setup opens next.
          void navigate("/job-finder/profile/setup");
        }}
        settings={store.settings}
        onUpdateAppearanceTheme={store.updateAppearanceTheme}
        onUpdateAiBehavior={async (input, options) => {
          const ok = await store.updateAiBehavior(input);
          if (ok && options?.undo)
            showToast({
              title: "Settings saved",
              tone: "success",
              action: { label: "Undo", onClick: options.undo },
            });
          return ok;
        }}
        onUpdateApplicationDefaults={store.updateApplicationDefaults}
        onUpdateResumeApproach={async (approach) => {
          const ok = await store.updateResumeApproach(approach);
          if (ok)
            showToast({ title: "Resume level saved", tone: "success" });
          return ok;
        }}
        onUpdateWorkspaceBehavior={store.updateWorkspaceBehavior}
      />
    </>
  );
}
