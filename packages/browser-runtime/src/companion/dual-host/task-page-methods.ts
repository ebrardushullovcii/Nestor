import type { DualHostBrowserRuntime } from "./dual-host-options";
import { type HostRouter, pinAccess } from "./host-router";

/**
 * Private tasks read the person's own signed-in pages (their mailbox and their
 * application history on job boards). When everything runs in the person's
 * browser, that is where they are signed in. Other tasks can leave their tab
 * for the person, which only the built-in browser keeps.
 */
export function createOptionalTaskPageMethods(
  router: HostRouter,
): Partial<Pick<DualHostBrowserRuntime, "withTaskPage">> {
  const { builtIn, companion } = router;
  if (!builtIn.withTaskPage || !companion.withTaskPage) return {};
  return {
    async withTaskPage(options, run) {
      const preference = router.getPreference();
      if (
        !options.privatePage ||
        preference.mode !== "always_external" ||
        !preference.pinnedBrowserId
      )
        return builtIn.withTaskPage!(options, run);
      const access = pinAccess(router, preference, options.signal);
      const pin = await access.ensureOnline();
      options.signal.throwIfAborted();
      if (!pin) throw new PersonBrowserOfflineError(access.unavailable());
      return companion.withTaskPage!(options, run);
    },
  };
}

/** The person's browser cannot be reached; the message says what to do. */
class PersonBrowserOfflineError extends Error {
  override name = "PersonBrowserOfflineError";
}
