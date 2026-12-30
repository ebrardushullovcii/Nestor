import { Suspense } from "react";

import { useState } from "react";

import {
  createSharedRouteLoader,
  lazyScreen,
  preloadWhenIdle,
} from "@renderer/lib/lazy-screen";

import {
  SCREEN_ENTRIES,
  searchSavedJobs,
} from "../search/build-search-entries";
import type { JobFinderGlobalSearchEntry } from "../search/search-entries";

import { JobFinderShortcutsDialog } from "./job-finder-shortcuts-dialog";

// The search palette opens on Ctrl+K, never at launch: its code loads once
// the window is idle, so the first open is still immediate.
const loadGlobalSearchDialog = createSharedRouteLoader(async () => ({
  default: (await import("../search/global-search"))
    .JobFinderGlobalSearchDialog,
}));
preloadWhenIdle([loadGlobalSearchDialog]);
const GlobalSearchDialog = lazyScreen(loadGlobalSearchDialog);

export function useShellDialogs() {
  const [isGlobalSearchOpen, setIsGlobalSearchOpen] = useState(false);
  const [globalSearchFocusRequest, setGlobalSearchFocusRequest] = useState(0);
  const [isShortcutsDialogOpen, setIsShortcutsDialogOpen] = useState(false);
  function openGlobalSearch() {
    setIsGlobalSearchOpen(true);
    setGlobalSearchFocusRequest((request) => request + 1);
  }

  function openShortcutsDialog() {
    setIsShortcutsDialogOpen(true);
  }

  return {
    isGlobalSearchOpen,
    setIsGlobalSearchOpen,
    globalSearchFocusRequest,
    isShortcutsDialogOpen,
    setIsShortcutsDialogOpen,
    openGlobalSearch,
    openShortcutsDialog,
  };
}

export function ShellDialogs({
  dialogs,
  handleGlobalSearchNavigate,
  platform,
}: {
  dialogs: ReturnType<typeof useShellDialogs>;
  handleGlobalSearchNavigate: (entry: JobFinderGlobalSearchEntry) => void;
  platform: "darwin" | "linux" | "win32";
}) {
  const {
    isGlobalSearchOpen,
    setIsGlobalSearchOpen,
    globalSearchFocusRequest,
    isShortcutsDialogOpen,
    setIsShortcutsDialogOpen,
  } = dialogs;
  return (
    <>
      {isGlobalSearchOpen ? (
        <Suspense fallback={null}>
          <GlobalSearchDialog
            entries={SCREEN_ENTRIES}
            searchMore={searchSavedJobs}
            focusRequest={globalSearchFocusRequest}
            onClose={() => setIsGlobalSearchOpen(false)}
            onNavigate={handleGlobalSearchNavigate}
          />
        </Suspense>
      ) : null}

      <JobFinderShortcutsDialog
        onClose={() => setIsShortcutsDialogOpen(false)}
        open={isShortcutsDialogOpen}
        platform={platform}
      />
    </>
  );
}
