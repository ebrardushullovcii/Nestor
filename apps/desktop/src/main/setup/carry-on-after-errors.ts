const QUIET_MS = 60_000;

/**
 * Electron answers an error nobody caught with a window that stops the whole
 * app until someone presses OK, also in the middle of a call. After OK the app
 * carries on anyway, so say it calmly and carry on at once. Every error is
 * still written to main-errors.log by desktop-process-trace.ts.
 *
 * Call it once there is a window: before that, Electron's is the only sign
 * that Nestor failed to start.
 */
export function carryOnAfterErrors(tell: () => void): void {
  let told = -Infinity;
  process.on("uncaughtException", () => {
    if (Date.now() - told < QUIET_MS) return;
    told = Date.now();
    try {
      tell();
    } catch {
      // Throwing here would close the app, and printing can fail as well.
    }
  });
}
