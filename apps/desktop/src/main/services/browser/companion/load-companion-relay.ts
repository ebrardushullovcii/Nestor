import type { CompanionRelay } from "./companion-relay";

let loading: Promise<CompanionRelay> | null = null;
let unsubscribe: (() => void) | undefined;
let closing = false;
let loaded: CompanionRelay | null = null;

export function getLoadedCompanionRelay() {
  return loaded;
}

export async function openPersonalHandoff(taskId: number, url: string) {
  if (!loaded) {
    const [{ createPreferencesStore }, { getJobStore }] = await Promise.all([
      import("@nestor/db/job-store"),
      import("../../job-store"),
    ]);
    const pref =
      createPreferencesStore(getJobStore()).settings.read().externalBrowser;
    if (!pref?.pinnedBrowserId || pref.mode === "built_in_only") return false;
  }
  return (await loadCompanionRelay()).openPersonalHandoff(taskId, url);
}

export function loadCompanionRelay(): Promise<CompanionRelay> {
  if (closing) return Promise.reject(new Error("Nestor is closing."));
  loading ??= import("./desktop-companion")
    .then(async ({ startDesktopCompanion }) => {
      const started = await startDesktopCompanion();
      unsubscribe = started.unsubscribe;
      loaded = started.relay;
      return loaded;
    })
    .catch((error: unknown) => {
      loading = null;
      throw error;
    });
  return loading;
}

export async function closeCompanionRelayIfLoaded() {
  closing = true;
  const relay = await loading?.catch(() => null);
  unsubscribe?.();
  unsubscribe = undefined;
  loading = null;
  loaded = null;
  await relay?.close();
}
