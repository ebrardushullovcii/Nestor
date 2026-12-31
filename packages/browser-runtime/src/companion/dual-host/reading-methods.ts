import type { DualHostBrowserRuntime } from "./dual-host-options";
import {
  shouldAutoSwitchReadError,
  isBlockedRenderedPage,
} from "./switch-rules";
import { type HostRouter, pinAccess } from "./host-router";

/** Reading and searching pages, in the browser that can. */
export function createOptionalReadingMethods(
  router: HostRouter,
): Partial<
  Pick<
    DualHostBrowserRuntime,
    "readRenderedPage" | "discoveryTabs" | "runAgentDiscovery"
  >
> {
  return {
    ...(router.builtIn.readRenderedPage || router.companion.readRenderedPage
      ? {
          async readRenderedPage(url, options) {
            const preference = router.getPreference();
            const mode = preference.mode;
            const readBuiltIn = () => {
              if (!router.builtIn.readRenderedPage)
                throw new Error("Rendered page reading is unavailable.");
              return router.builtIn.readRenderedPage(url, options);
            };
            if (mode === "built_in_only") return readBuiltIn();
            const access = pinAccess(router, preference, options?.signal);
            if (mode === "always_external") {
              if (!preference.pinnedBrowserId) return readBuiltIn();
              options?.signal?.throwIfAborted();
              const pin = await access.ensureOnline();
              options?.signal?.throwIfAborted();
              if (!pin || !router.companion.readRenderedPage)
                throw new Error(access.unavailable());
              return router.companion.readRenderedPage(url, options);
            }
            const tryCompanion = async () => {
              if (
                options?.signal?.aborted ||
                !preference.pinnedBrowserId ||
                !router.companion.readRenderedPage
              )
                return null;
              const pin = await access.ensureOnline().catch(() => null);
              if (options?.signal?.aborted) options.signal.throwIfAborted();
              if (!pin) return null;
              try {
                return await router.companion.readRenderedPage(url, options);
              } catch (companionError) {
                if (options?.signal?.aborted) throw companionError;
                return null;
              }
            };
            let builtInResult: {
              html: string;
              finalUrl: string;
              visibleText?: string;
            };
            try {
              builtInResult = await readBuiltIn();
            } catch (builtInError) {
              if (
                options?.signal?.aborted ||
                !shouldAutoSwitchReadError(builtInError)
              )
                throw builtInError;
              const switched = await tryCompanion();
              if (switched) return switched;
              throw builtInError;
            }
            if (
              !options?.signal?.aborted &&
              preference.pinnedBrowserId &&
              router.companion.readRenderedPage &&
              (await isBlockedRenderedPage(url, builtInResult))
            ) {
              const switched = await tryCompanion();
              if (switched) return switched;
            } else if (
              options?.ready &&
              !options.signal?.aborted &&
              preference.pinnedBrowserId &&
              !options.ready(builtInResult.html)
            ) {
              // A successful navigation can still be an unmounted shell.
              // Use the caller's existing readiness hint on both documents.
              const switched = await tryCompanion();
              if (switched && options.ready(switched.html)) return switched;
            }
            return builtInResult;
          },
        }
      : {}),
    ...(router.companion.discoveryTabs
      ? {
          discoveryTabs: {
            ...router.companion.discoveryTabs,
            async reopen(site, verification, retry) {
              const preference = router.getPreference();
              if (
                !preference.pinnedBrowserId ||
                preference.mode === "built_in_only"
              )
                return null;
              const access = pinAccess(router, preference);
              if (!(await access.ensureOnline()))
                throw new Error(access.unavailable());
              return (
                router.companion.discoveryTabs?.reopen?.(
                  site,
                  verification,
                  retry,
                ) ?? null
              );
            },
          },
        }
      : {}),
    ...(router.builtIn.runAgentDiscovery || router.companion.runAgentDiscovery
      ? {
          async runAgentDiscovery(source, options) {
            const preference = router.getPreference();
            const { mode, pinnedBrowserId } = preference;
            const { signal } = options;
            signal?.throwIfAborted();
            const access = pinAccess(router, preference, signal);
            const external = async (
              next: typeof options,
              previousReason?: string | null,
            ) => {
              const pin = await access.ensureOnline();
              signal?.throwIfAborted();
              if (!pin || !router.companion.runAgentDiscovery)
                throw new Error(access.unavailable());
              return router.companion.runAgentDiscovery(source, {
                ...next,
                companion: {
                  state: "active",
                  afterRenderedRead: !!next.afterRenderedRead,
                  ...(previousReason ? { previousReason } : {}),
                },
              });
            };
            const auto = mode === "auto_switch_on_issue" && !!pinnedBrowserId;
            if (
              (mode === "always_external" && pinnedBrowserId) ||
              (auto &&
                (options.afterRenderedRead || options.resumeDiscoveryTabId))
            )
              return external(options);
            if (!router.builtIn.runAgentDiscovery)
              throw new Error("Interactive search is unavailable.");
            let checkpoint = options.resumeCheckpoint;
            let requested = false;
            const first = await router.builtIn.runAgentDiscovery(
              source,
              auto
                ? {
                    ...options,
                    companion: {
                      state: "available",
                      requestContinuation() {
                        requested = true;
                      },
                    },
                    onCheckpoint(value) {
                      checkpoint = value;
                      return options.onCheckpoint?.(value);
                    },
                  }
                : options,
            );
            const blocked = first.agentMetadata?.accessBlockerReason;
            if (
              !auto ||
              (!requested &&
                blocked !== "auth_required" &&
                blocked !== "site_protection")
            )
              return first;
            const parked = first.agentMetadata?.parkedTab;
            let switched = false;
            try {
              const second = await external(
                {
                  ...options,
                  ...(checkpoint ? { resumeCheckpoint: checkpoint } : {}),
                },
                first.agentMetadata?.phaseCompletionReason,
              );
              switched = true;
              if (!first.jobs.length) return second;
              const jobs = new Map(
                first.jobs.map((job) => [job.canonicalUrl, job]),
              );
              for (const job of second.jobs) jobs.set(job.canonicalUrl, job);
              return {
                ...second,
                startedAt: first.startedAt,
                jobs: [...jobs.values()],
              };
            } catch (error) {
              // A connected profile can still fail to open or attach a tab.
              // Preserve the original handoff and any jobs already collected.
              if (
                !signal?.aborted &&
                !(error instanceof Error && error.name === "AbortError") &&
                !switched &&
                (parked?.tabId || (requested && first.jobs.length))
              )
                return first;
              throw error;
            } finally {
              if (parked?.tabId && (signal?.aborted || switched))
                await router.builtIn
                  .closeParkedTab?.(source, parked)
                  .catch(() => undefined);
            }
          },
        }
      : {}),
  };
}
