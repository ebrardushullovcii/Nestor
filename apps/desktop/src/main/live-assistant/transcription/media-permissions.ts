import { app, desktopCapturer, session, type WebContents } from "electron";
import type { PrivacyAccess } from "./privacy-access";

/**
 * Microphone and call-audio access for the app's own pages only. System
 * audio comes from `getDisplayMedia` loopback: native on Windows, and on
 * macOS 14.2+ through Chromium's Core Audio tap, which needs its own permission
 * and is silent without it (`privacy-access.ts`). The Copy
 * buttons need a permission here too: what isn't named is refused.
 */
const COPY = "clipboard-sanitized-write";

function isAppUrl(value: string): boolean {
  if (value.startsWith("file://")) return true;
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  if (!rendererUrl) return false;
  try {
    return new URL(value).origin === new URL(rendererUrl).origin;
  } catch {
    return false;
  }
}

const isAppContents = (contents: WebContents | null) =>
  contents !== null && !contents.isDestroyed() && isAppUrl(contents.getURL());

/** Call before `app.whenReady()`: Chromium reads features at startup. */
export function enableSystemAudioLoopback(): void {
  if (process.platform !== "darwin") return;
  app.commandLine.appendSwitch(
    "enable-features",
    "MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride",
  );
}

export function configureMediaPermissions(
  access: () => PrivacyAccess | undefined,
): void {
  const { defaultSession } = session;
  defaultSession.setPermissionCheckHandler(
    (contents, permission, origin) =>
      (permission === "media" || permission === COPY) &&
      (isAppContents(contents) || origin === "file://" || isAppUrl(origin)),
  );
  defaultSession.setPermissionRequestHandler((contents, permission, callback) =>
    callback(
      (permission === "media" ||
        permission === "display-capture" ||
        permission === COPY) &&
        isAppContents(contents),
    ),
  );
  defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    if (
      !isAppUrl(request.securityOrigin) &&
      request.securityOrigin !== "file://"
    ) {
      callback({});
      return;
    }
    access()?.asked();
    void desktopCapturer
      .getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } })
      .then(([screen]) =>
        callback({
          ...(request.videoRequested && screen ? { video: screen } : {}),
          ...(request.audioRequested ? { audio: "loopback" as const } : {}),
        }),
      )
      .catch(() => callback({}))
      .finally(() => access()?.check());
  });
}
