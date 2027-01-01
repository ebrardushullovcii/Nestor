/**
 * A web address the app prints is something the person expects to open, and
 * a file the app wrote is something they expect to find. These two controls
 * make both true everywhere instead of leaving URLs and paths as inert text.
 *
 * Links open in the Job Finder browser (ADR 0017): the same window a search
 * or an application used, so a sign-in it holds carries over. Files are
 * revealed in the operating system's file manager; nothing is executed.
 */

export function openUrlInJobFinderBrowser(url: string): void {
  void window.nestor.browser.command({ type: "open", url });
}
