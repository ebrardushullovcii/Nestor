import type {
  BrowserSignInSources,
  DesktopBrowserImportResult,
  ImportBrowserSignInsInput,
} from "@nestor/contracts";
import type { EmbeddedBrowser } from "./embedded-browser";
import {
  CHROMIUM_FAMILIES,
  FIREFOX_FAMILY,
  type ImportEnvironment,
  defaultImportEnvironment,
} from "./profile-import/browser-families";
import { listBrowserImportSources } from "./profile-import/sources";
import { importSignInsFromBrowser } from "./profile-import/import-cookies";

// Loaded on demand as one piece: nothing here is needed until the person imports.
export { importSignInsFromBrowser, listBrowserImportSources };
export { readBrowserPasswords } from "./profile-import/passwords";

/** The device's profiles for the Assistant: names only, never ids or paths. */
export async function listSignInSourcesByName(
  env: ImportEnvironment = defaultImportEnvironment(),
): Promise<BrowserSignInSources> {
  const listed = await listBrowserImportSources(env);
  return {
    sources: listed.sources.map(({ id, passwordImport, ...source }) => {
      void id;
      void passwordImport;
      return source;
    }),
    note: listed.note,
  };
}

/** Imports from the profile the person named by browser and profile name. */
export async function importSignInsByName(
  host: EmbeddedBrowser,
  choice: ImportBrowserSignInsInput,
  env: ImportEnvironment = defaultImportEnvironment(),
): Promise<DesktopBrowserImportResult> {
  const label =
    [...CHROMIUM_FAMILIES, FIREFOX_FAMILY].find(
      (family) => family.browser === choice.browser,
    )?.label ?? choice.browser;
  const profiles = (await listBrowserImportSources(env)).sources.filter(
    (source) => source.browser === choice.browser,
  );
  const wanted = choice.profileLabel?.toLowerCase();
  const matches = wanted
    ? profiles.filter((source) => source.profileLabel.toLowerCase() === wanted)
    : profiles;
  // Every profile of a browser this device cannot read gives the same answer.
  const chosen =
    matches.length === 1 ||
    (matches.length > 1 && matches.every((source) => !source.supported))
      ? matches[0]
      : undefined;
  if (!chosen)
    return {
      status: "failed",
      cookieCount: 0,
      siteCount: 0,
      message: profiles.length
        ? `${label} has more than one profile here: ${profiles.map((source) => source.profileLabel).join(", ")}. Say which one.`
        : `No ${label} profile with cookies was found on this device.`,
    };
  return importSignInsFromBrowser(host, { sourceId: chosen.id }, env);
}
