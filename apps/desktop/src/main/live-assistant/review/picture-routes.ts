import {
  LiveKeepPictureSchema,
  NonEmptyStringSchema,
  type LiveImageInput,
} from "@nestor/contracts";
import { app, shell, type IpcMainInvokeEvent } from "electron";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chooseSavePath } from "../../routes/resume-export-path";
import { resolveDesktopUserDataDirectory } from "../../setup/user-data-directory";
import type { LiveAssistantHost } from "../live-assistant-host";
import { endingOf, PICTURE_FOLDER } from "./picture-files";

type Host = Pick<LiveAssistantHost, "core">;

/** "Screen.jpg" in Documents, with the ending of what was saved. */
function suggestedPath({ name, mimeType }: LiveImageInput) {
  const plain = path.parse(name.replace(/[\\/:*?"<>|]/gu, " ")).name.trim();
  return path.join(
    app.getPath("documents"),
    `${plain || "Picture"}.${endingOf(mimeType)}`,
  );
}

/** The pictures saved with calls. */
export const pictureRoutes = {
  readPicture: ({ core }: Host, input: unknown) =>
    core.pictures?.read(NonEmptyStringSchema.parse(input)) ?? null,
  keepPicture: ({ core }: Host, input: unknown) =>
    core.pictures?.keep(LiveKeepPictureSchema.parse(input)),
  deletePicture: ({ core }: Host, input: unknown) =>
    core.pictures?.remove(NonEmptyStringSchema.parse(input)),
  savePictureAs: async (
    { core }: Host,
    input: unknown,
    { sender }: IpcMainInvokeEvent,
  ) => {
    const image = core.pictures?.read(NonEmptyStringSchema.parse(input));
    if (!image) throw new Error("This picture was already deleted.");
    const file = await chooseSavePath(sender, suggestedPath(image), {
      title: "Save picture",
      name: "Picture",
      extension: endingOf(image.mimeType),
    });
    if (file) await writeFile(file, image.bytes);
  },
  picturesUsed: ({ core }: Host) =>
    core.pictures?.used() ?? { count: 0, bytes: 0 },
  deletePictures: ({ core }: Host) => core.pictures?.removeAll(),
  openPictureFolder: async () => {
    const folder = path.join(
      resolveDesktopUserDataDirectory(app),
      PICTURE_FOLDER,
    );
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (await shell.openPath(folder))
      throw new Error("Couldn’t open the folder.");
  },
};
