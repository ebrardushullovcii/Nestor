import type { LiveImageInput } from "@nestor/contracts";
import type { PictureFile, PictureFiles } from "@nestor/live-assistant";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/** In the user data folder. */
export const PICTURE_FOLDER = "call-pictures";
const ENDINGS = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
} as const;
export const endingOf = (type: LiveImageInput["mimeType"]) => ENDINGS[type];

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const ID = new RegExp(`^${UUID}$`, "iu");
/** Also one that was never finished. */
const OURS = new RegExp(`^${UUID}\\.(?:png|jpg|webp)(?:\\.part)?$`, "iu");

/** Only an id Nestor made, so no path can leave the folder. */
function safe(id: string) {
  if (!ID.test(id)) throw new Error("Not the id of a saved picture.");
  return id;
}

const isGone = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** What is in a folder. Undefined when that can't be told right now. */
function namesIn(folder: string) {
  try {
    return readdirSync(folder);
  } catch (error) {
    if (isGone(error)) return [];
    console.warn("[Live Assistant] Saved pictures can't be listed:", error);
    return undefined;
  }
}

function removeLater(entry: string) {
  try {
    rmSync(entry, { recursive: true, force: true });
  } catch (error) {
    // In use, on Windows. The next cleaning finds it again.
    console.warn("[Live Assistant] A picture is deleted later:", error);
  }
}

/** One folder per call, one file per picture, readable by this person only. */
export function pictureFiles(
  folder: string,
  smaller: (image: LiveImageInput) => Omit<LiveImageInput, "name">,
): PictureFiles {
  const folderOf = (sessionId: string) => path.join(folder, safe(sessionId));
  const nameOf = ({ id, mimeType }: PictureFile) =>
    `${safe(id)}.${ENDINGS[mimeType]}`;
  const fileOf = (file: PictureFile) =>
    path.join(folderOf(file.sessionId), nameOf(file));

  /** Removes what isn't wanted in one call's folder. Returns what is there. */
  function tidyCall(sessionId: string, wanted: ReadonlySet<string>) {
    const names = namesIn(folderOf(sessionId));
    for (const name of names ?? [])
      if (OURS.test(name) && !wanted.has(name))
        removeLater(path.join(folderOf(sessionId), name));
    return names;
  }
  return {
    write(place, image) {
      const { mimeType, bytes } = smaller(image);
      const file = fileOf({ ...place, mimeType });
      const unfinished = file + ".part";
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      try {
        writeFileSync(unfinished, bytes, { mode: 0o600 });
        renameSync(unfinished, file);
      } catch (error) {
        removeLater(unfinished);
        throw error;
      }
      return { mimeType, byteSize: bytes.byteLength };
    },
    read(file) {
      try {
        return new Uint8Array(readFileSync(fileOf(file)));
      } catch (error) {
        if (!isGone(error))
          console.warn("[Live Assistant] A picture can't be read:", error);
        return null;
      }
    },
    remove: (file) => rmSync(fileOf(file), { force: true }),
    removeCall: (sessionId) =>
      rmSync(folderOf(sessionId), { recursive: true, force: true }),
    tidy(saved) {
      const calls = new Map<string, PictureFile[]>();
      for (const file of saved)
        calls.set(file.sessionId, [...(calls.get(file.sessionId) ?? []), file]);
      // Anything else in there isn't Nestor's to delete.
      for (const name of namesIn(folder) ?? [])
        if (ID.test(name) && !calls.has(name))
          removeLater(path.join(folder, name));
      return [...calls].flatMap(([sessionId, files]) => {
        const there = tidyCall(sessionId, new Set(files.map(nameOf)));
        return files
          .filter((file) => there && !there.includes(nameOf(file)))
          .map((file) => file.id);
      });
    },
  };
}
