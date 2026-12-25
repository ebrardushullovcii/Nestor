import {
  LIVE_PICTURE_DAYS,
  type LiveCallPicture,
  type LiveImageInput,
  type LiveKeepPicture,
  type LiveTurn,
} from "@nestor/contracts";
import { isoAt, type LiveServices } from "../live-services";

const KEPT_MS = LIVE_PICTURE_DAYS * 24 * 60 * 60 * 1000;
const CLEAN_MS = 60 * 60 * 1000;
const NOT_SAVED =
  "Nestor couldn’t save a picture from this call. The disk may be full. Your answers go on as usual.";

export type PictureFile = Pick<
  LiveCallPicture,
  "id" | "sessionId" | "mimeType"
>;

/** Where the pictures themselves are. The store has a row about each. */
export interface PictureFiles {
  /** Makes it smaller where that costs no detail, and says what it wrote. */
  readonly write: (
    place: Omit<PictureFile, "mimeType">,
    image: LiveImageInput,
  ) => Pick<LiveCallPicture, "mimeType" | "byteSize">;
  /** Null when it is gone. */
  readonly read: (file: PictureFile) => Uint8Array | null;
  readonly remove: (file: PictureFile) => void;
  readonly removeCall: (sessionId: string) => void;
  /** Removes every other picture. Returns the ids of those that have no file. */
  readonly tidy: (saved: readonly PictureFile[]) => readonly string[];
}

/** What a call needs of them, and what the person can do with them. */
export interface SavedPictures {
  /** Never throws: an answer doesn't depend on it. */
  readonly save: (turn: LiveTurn, images: readonly LiveImageInput[]) => void;
  readonly read: (id: string) => LiveImageInput | null;
  readonly keep: (input: LiveKeepPicture) => void;
  readonly remove: (id: string) => void;
  readonly removeAll: () => void;
  /** The running call has some in memory, which must not go out again. */
  readonly whenAllRemoved: (then: () => void) => void;
  /** The call is deleted, and its rows with it. */
  readonly removeCall: (sessionId: string) => void;
  readonly used: () => { count: number; bytes: number };
  /** What is too old or was left behind goes. What can't be deleted now goes next time. */
  readonly clean: () => void;
  readonly close: () => void;
}

const same = (one: LiveImageInput, other: LiveImageInput) =>
  one.bytes.byteLength === other.bytes.byteLength &&
  one.bytes.every((byte, at) => byte === other.bytes[at]);

const different = (images: readonly LiveImageInput[]) =>
  images.filter(
    (image, at) => !images.slice(0, at).some((other) => same(other, image)),
  );

/** A file that can't be deleted now is no reason to stop; `clean` tries again. */
function attempt(what: string, run: () => void) {
  try {
    run();
  } catch (error) {
    console.warn(`[Live Assistant] ${what}`, error);
  }
}

type Services = Omit<LiveServices, "pictures">;
/** Written since the start. Their rows can wait for a store that is in use. */
type Written = Map<string, PictureFile>;

/** Writes the pictures of one answer. */
function saving(services: Services, files: PictureFiles, written: Written) {
  let told = false;
  function add(turn: LiveTurn, image: LiveImageInput) {
    const place = { id: services.newId(), sessionId: turn.sessionId };
    const file = { ...place, ...files.write(place, image) };
    written.set(file.id, file);
    try {
      services.store.pictures.add({
        ...file,
        turnId: turn.id,
        name: image.name,
        createdAt: isoAt(services.clock()),
      });
    } catch (error) {
      written.delete(file.id);
      files.remove(file);
      throw error;
    }
  }
  return (turn: LiveTurn, images: readonly LiveImageInput[]) => {
    if (services.settings().keepPictures === "never") return;
    try {
      for (const image of different(images)) add(turn, image);
      told = false;
    } catch (error) {
      console.error("[Live Assistant] A picture was not saved:", error);
      // Once, not again with every question.
      if (!told) services.emit({ type: "problem", message: NOT_SAVED });
      told = true;
    }
  };
}

/** Rows decide what stays; the files follow, now or at the next cleaning. */
function cleaning(services: Services, files: PictureFiles, written: Written) {
  const { pictures: rows } = services.store;
  function forget({ id }: { id: string }) {
    rows.gone(id);
    written.delete(id);
  }
  function expire() {
    if (services.settings().keepPictures !== "week") return false;
    const old = rows.endedBefore(isoAt(services.clock() - KEPT_MS));
    old.forEach(forget);
    return old.length > 0;
  }
  function clean() {
    attempt("Old pictures could not be cleaned up:", () => {
      const expired = expire();
      const left = rows.left();
      for (const { id } of left) written.delete(id);
      const missing = files.tidy([...left, ...written.values()]);
      missing.forEach((id) => forget({ id }));
      if (expired || missing.length) services.emit({ type: "history" });
    });
  }
  return { forget, clean };
}

/** The pictures that went to the AI, kept with their call for as long as the person chose. */
export function savedPictures(
  services: Services,
  files: PictureFiles,
): SavedPictures {
  const { pictures: rows } = services.store;
  const written: Written = new Map();
  let allRemoved: () => void = () => undefined;
  const { forget, clean } = cleaning(services, files, written);
  const changed = () => services.emit({ type: "history" });
  const timer = setInterval(clean, CLEAN_MS);
  clean();
  return {
    save: saving(services, files, written),
    read(id) {
      const row = rows.get(id);
      const bytes = row && !row.gone ? files.read(row) : null;
      return row && bytes
        ? { name: row.name, mimeType: row.mimeType, bytes }
        : null;
    },
    keep({ id, kept }) {
      if (rows.get(id)?.gone !== false)
        throw new Error("This picture was already deleted.");
      rows.keep(id, kept);
      changed();
    },
    remove(id) {
      const row = rows.get(id);
      if (!row || row.gone) return;
      forget(row);
      attempt("A picture is deleted later:", () => files.remove(row));
      changed();
    },
    whenAllRemoved: (then) => void (allRemoved = then),
    removeAll() {
      allRemoved();
      rows.left().forEach(forget);
      written.clear();
      attempt("Some pictures are deleted later:", () => files.tidy([]));
      changed();
    },
    removeCall(sessionId) {
      for (const file of written.values())
        if (file.sessionId === sessionId) written.delete(file.id);
      attempt("The pictures of a call are deleted later:", () =>
        files.removeCall(sessionId),
      );
    },
    used: () => rows.used(),
    clean,
    close: () => clearInterval(timer),
  };
}
