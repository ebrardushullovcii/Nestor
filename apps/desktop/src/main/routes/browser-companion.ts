import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import {
  CompanionLaunchProfileInputSchema,
  CompanionLaunchResultSchema,
  CompanionPinBrowserInputSchema,
  CompanionStartPairInputSchema,
  CompanionStatusSchema,
  CompanionTestConnectionInputSchema,
  CompanionTestConnectionResultSchema,
  CompanionUnpairBrowserInputSchema,
} from "@nestor/contracts";
import type { EmbeddedBrowser } from "../services/browser/embedded-browser";

export function registerBrowserCompanionRoutes(
  ipc: IpcMain,
  owner: (event: IpcMainInvokeEvent) => Promise<EmbeddedBrowser>,
) {
  const subscribed = new WeakSet<WebContents>();
  async function companion(event: IpcMainInvokeEvent) {
    const browser = await owner(event);
    const { loadCompanionRelay } =
      await import("../services/browser/companion/load-companion-relay");
    const relay = await loadCompanionRelay();
    const { sender } = event;
    if (!sender.isDestroyed() && !subscribed.has(sender)) {
      subscribed.add(sender);
      const dispose = relay.onStatusChanged((status) => {
        if (!sender.isDestroyed() && browser.ownsRenderer(sender.id))
          sender.send(
            "browser-companion:status-changed",
            CompanionStatusSchema.parse(status),
          );
      });
      sender.once("destroyed", dispose);
    }
    return relay;
  }
  ipc.handle("browser-companion:get-status", async (event) =>
    CompanionStatusSchema.parse(await (await companion(event)).getStatus()),
  );
  ipc.handle(
    "browser-companion:start-pairing",
    async (event, input: unknown) => {
      const relay = await companion(event);
      const { profileKey } = CompanionStartPairInputSchema.parse(input ?? {});
      return CompanionStatusSchema.parse(await relay.startPairing(profileKey));
    },
  );
  ipc.handle("browser-companion:cancel-pairing", async (event) =>
    CompanionStatusSchema.parse((await companion(event)).cancelPairing()),
  );
  ipc.handle(
    "browser-companion:launch-profile",
    async (event, input: unknown) =>
      CompanionLaunchResultSchema.parse(
        await (
          await companion(event)
        ).launchProfile(CompanionLaunchProfileInputSchema.parse(input)),
      ),
  );
  ipc.handle("browser-companion:pin-browser", async (event, input: unknown) =>
    CompanionStatusSchema.parse(
      (await companion(event)).pinBrowser(
        CompanionPinBrowserInputSchema.parse(input).browserId,
      ),
    ),
  );
  ipc.handle(
    "browser-companion:unpair-browser",
    async (event, input: unknown) =>
      CompanionStatusSchema.parse(
        (await companion(event)).unpairBrowser(
          CompanionUnpairBrowserInputSchema.parse(input).browserId,
        ),
      ),
  );
  ipc.handle(
    "browser-companion:test-connection",
    async (event, input: unknown) =>
      CompanionTestConnectionResultSchema.parse(
        await (
          await companion(event)
        ).testConnection(
          CompanionTestConnectionInputSchema.parse(input ?? {}).browserId,
        ),
      ),
  );
  ipc.handle("browser-companion:reveal-extension-folder", async (event) =>
    CompanionLaunchResultSchema.parse(
      await (await companion(event)).revealExtensionFolder(),
    ),
  );
}
