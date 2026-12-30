/** An edge or corner of a window, as Electron names its cursor. */
const EDGES = {
  n: 1,
  w: 2,
  s: 4,
  e: 8,
  nw: 1 | 2,
  ne: 1 | 8,
  sw: 4 | 2,
  se: 4 | 8,
} as const;
type Edge = keyof typeof EDGES;
export type MacCursor =
  | "arrow"
  | "grab"
  | "grabbing"
  | "hand"
  | "text"
  | `${Edge}-resize`;

const NAMES: Readonly<Record<string, string>> = {
  arrow: "arrowCursor",
  grab: "openHandCursor",
  grabbing: "closedHandCursor",
  hand: "pointingHandCursor",
  text: "IBeamCursor",
};
/** Before macOS 15 the corners had no public one. */
const OLD_EDGES: Record<Edge, string> = {
  n: "resizeUpDownCursor",
  s: "resizeUpDownCursor",
  w: "resizeLeftRightCursor",
  e: "resizeLeftRightCursor",
  nw: "_windowResizeNorthWestSouthEastCursor",
  se: "_windowResizeNorthWestSouthEastCursor",
  ne: "_windowResizeNorthEastSouthWestCursor",
  sw: "_windowResizeNorthEastSouthWestCursor",
};
const EVERY_DIRECTION = 3;
const UTF8 = 0x08000100;

/**
 * macOS shows only the front app's cursor. The window server lets a process
 * behind it set one too, through a property that has no public name.
 */
async function openCursors() {
  const { default: koffi } = await import("koffi");
  const objc = koffi.load("/usr/lib/libobjc.A.dylib");
  const frameworks = "/System/Library/Frameworks/";
  const graphics = koffi.load(
    frameworks + "CoreGraphics.framework/CoreGraphics",
  );
  const foundation = koffi.load(
    frameworks + "CoreFoundation.framework/CoreFoundation",
  );
  const connection = graphics.func("int CGSMainConnectionID()")() as number;
  const refused = graphics.func(
    "int CGSSetConnectionProperty(int, int, void *, void *)",
  )(
    connection,
    connection,
    foundation.func(
      "void *CFStringCreateWithCString(void *, const char *, uint32_t)",
    )(null, "SetsCursorInBackground", UTF8),
    koffi.decode(foundation.symbol("kCFBooleanTrue", "void *"), "void *"),
  ) as number;
  if (refused) throw new Error("macOS refused the cursor: " + refused);

  const selector = objc.func("void *sel_registerName(const char *)");
  const send = objc.func("objc_msgSend", "void *", ["void *", "void *"]);
  const sendEdge = objc.func("objc_msgSend", "void *", [
    "void *",
    "void *",
    "uint64_t",
    "uint64_t",
  ]);
  const has = objc.func("void *class_getClassMethod(void *, void *)");
  const cursors: unknown = objc.func("void *objc_getClass(const char *)")(
    "NSCursor",
  );
  const set: unknown = selector("set");
  const atEdge: unknown = selector(
    "frameResizeCursorFromPosition:inDirections:",
  );
  const named = (name: string): unknown => {
    const method: unknown = selector(name);
    return has(cursors, method) ? send(cursors, method) : null;
  };
  function find(cursor: MacCursor): unknown {
    const name = NAMES[cursor];
    if (name) return named(name);
    const edge = cursor.slice(0, -"-resize".length) as Edge;
    return has(cursors, atEdge)
      ? sendEdge(cursors, atEdge, EDGES[edge], EVERY_DIRECTION)
      : named(OLD_EDGES[edge]);
  }
  return (cursor: MacCursor) => {
    const found = find(cursor);
    if (found) send(found, set);
  };
}

let opened: ReturnType<typeof openCursors> | undefined;
/** Sets the Mac's cursor, also while another app is in front. */
export const macCursors = () => (opened ??= openCursors());
