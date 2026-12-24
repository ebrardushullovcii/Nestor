import { session } from "electron";

/** Without a title, Windows puts the file's raw address above the save window. */
export function titleExports() {
  session.defaultSession.on("will-download", (_event, item) => {
    if (item.getURL().startsWith("blob:"))
      item.setSaveDialogOptions({ title: "Save file" });
  });
}
