import type { IpcMain, IpcMainInvokeEvent } from "electron";
import {
  AddBrowserJobInputSchema,
  AddBrowserJobResultSchema,
  browserAgentPermissionsOf,
  DesktopBrowserCommandSchema,
  DesktopBrowserImportInputSchema,
  DesktopBrowserImportResultSchema,
  DesktopBrowserImportSourcesSchema,
  DesktopBrowserSnapshotSchema,
  DesktopBrowserViewportSchema,
  intendedAccountEmail,
  SiteIconsInputSchema,
  SiteIconsSchema,
} from "@nestor/contracts";
import { loadEmbeddedBrowser } from "../services/browser/load-embedded-browser";
import { getSiteIconCache } from "../services/browser/embedded/site-icon-cache";
import { getJobStore } from "../services/job-store";
import { scoreUnscoredJobs } from "../services/job-commands";
import { registerBrowserCompanionRoutes } from "./browser-companion";
import { registerBrowserPasswordRoutes } from "./browser-passwords";
import { BROWSER_JOB_PAGE_HTML } from "./browser-job-page";

export function registerBrowserRoutes(ipc: IpcMain): void {
  // The browser loads after the first window; each call waits for it here.
  const owner = async (event: IpcMainInvokeEvent) => {
    const host = await loadEmbeddedBrowser();
    if (
      !host.ownsRenderer(event.sender.id) ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error("Browser controls are available only in the app window.");
    }
    return host;
  };
  registerBrowserCompanionRoutes(ipc, owner);
  registerBrowserPasswordRoutes(ipc, owner);
  ipc.handle("browser:add-job", async (event, input: unknown) => {
    const host = await owner(event);
    const { tabId } = AddBrowserJobInputSchema.parse(input);
    const page = await host.readTab<string>(tabId, BROWSER_JOB_PAGE_HTML);
    if (!page)
      throw new Error("Wait for this page to finish loading, then try again.");
    // Job Finder's AI loads on first use, not with main.
    const [
      { readJobFromBrowserPage },
      { savePageJobs },
      { startJobFinderRuntime },
    ] = await Promise.all([
      import("../services/job-finder/discovery/browser-page-job"),
      import("@nestor/job-finder/job-commands"),
      import("../services/job-finder/startup/runtime"),
    ]);
    const { aiClient, browserRuntime, repository } =
      await startJobFinderRuntime();
    const { posting, fullListingRead, warning } = await readJobFromBrowserPage(
      aiClient,
      {
        html: page.value,
        pageUrl: page.url,
        browser: {
          runtime: browserRuntime,
          async readContext() {
            const [profile, searchPreferences] = await Promise.all([
              repository.getProfile(),
              repository.getSearchPreferences(),
            ]);
            return {
              profile,
              searchPreferences,
              readIntendedAccountEmail: async () =>
                intendedAccountEmail(await repository.getProfile()),
              readBrowserPermissions: async () =>
                browserAgentPermissionsOf(await repository.getSettings()),
            };
          },
        },
      },
    );
    const [jobId] = savePageJobs(getJobStore(), {
      postings: [posting],
      pageUrl: page.url,
      fullListingRead,
    }).ids;
    if (jobId === undefined)
      throw new Error("This job could not be saved. Try again.");
    // The job is saved now; its fit is judged in the background.
    scoreUnscoredJobs();
    return AddBrowserJobResultSchema.parse({
      jobId: String(jobId),
      title: posting.title,
      company: posting.company,
      planName: null,
      ...(warning ? { warning } : {}),
    });
  });
  // Job sites' own icons from the local cache (never fetched here: only a
  // page the browser loads adds one, from its own origin).
  ipc.handle("browser:site-icons", async (event, input: unknown) => {
    const host = await owner(event);
    const { urls } = SiteIconsInputSchema.parse(input);
    const cache = await getSiteIconCache();
    host.watchSiteIcons(cache);
    return SiteIconsSchema.parse({ icons: await cache.get(urls) });
  });
  ipc.handle("browser:get-state", async (event) =>
    (await owner(event)).getState(),
  );
  ipc.handle("browser:command", async (event, input: unknown) =>
    (await owner(event)).command(DesktopBrowserCommandSchema.parse(input)),
  );
  ipc.handle("browser:set-viewport", async (event, input: unknown) => {
    (await owner(event)).setViewport(DesktopBrowserViewportSchema.parse(input));
  });
  ipc.handle("browser:capture-page", async (event) =>
    DesktopBrowserSnapshotSchema.parse(
      await (await owner(event)).captureActivePage(),
    ),
  );
  ipc.handle("browser:list-import-sources", async (event) => {
    await owner(event);
    const { listBrowserImportSources } =
      await import("../services/browser/profile-import/browser-profile-import");
    return DesktopBrowserImportSourcesSchema.parse(
      await listBrowserImportSources(),
    );
  });
  ipc.handle("browser:import-from-browser", async (event, input: unknown) => {
    const host = await owner(event);
    const { importSignInsFromBrowser } =
      await import("../services/browser/profile-import/browser-profile-import");
    return DesktopBrowserImportResultSchema.parse(
      await importSignInsFromBrowser(
        host,
        DesktopBrowserImportInputSchema.parse(input),
      ),
    );
  });
}
