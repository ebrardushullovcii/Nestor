import type { ApplyUploadFile } from "@nestor/contracts";
import type { ElementHandle, Locator } from "playwright";

export interface AttachFileOutcome {
  methodUsed: "input" | "chooser" | "drop";
  /** True when a synthetic drop event's default action was prevented by a page handler. */
  dropDefaultPrevented?: boolean;
  /** True when the file input held the chosen file immediately after dispatch. */
  heldInInput?: boolean;
  /** True when dispatching the gesture changed the target input's FileList to hold the file. */
  fileStateChanged?: boolean;
  /** True when the target element disconnected from the DOM during attachment. */
  targetDisconnected?: boolean;
  /** Name or id of the file input that actually received the file, when known. */
  boundInputField?: string | null;
  /** Stamped `data-nestor-control-ref` of the connected file input that received the file. */
  boundInputNodeRef?: string | null;
}

type InputFileSnapshot = readonly { name: string; size: number }[];

export async function resolveFirstElementHandle(
  locator: Locator,
): Promise<ElementHandle<Element> | null> {
  const handles = await locator.elementHandles().catch(() => []);
  const [first, ...rest] = handles;
  for (const extra of rest) {
    await extra.dispose().catch(() => undefined);
  }
  return (first as ElementHandle<Element> | undefined) ?? null;
}

export async function readPostInputState(
  input: Locator | ElementHandle<Node>,
  fileName: string,
): Promise<{
  heldInInput: boolean;
  targetDisconnected: boolean;
  boundInputField: string | null;
  boundInputNodeRef: string | null;
  files: InputFileSnapshot;
}> {
  const inspect = (
    node: Node,
    expectedName: string,
  ): {
    heldInInput: boolean;
    targetDisconnected: boolean;
    boundInputField: string | null;
    boundInputNodeRef: string | null;
    files: { name: string; size: number }[];
  } => {
    const disconnected = !node.isConnected;
    if (!(node instanceof HTMLInputElement) || node.type !== "file") {
      return {
        heldInInput: false,
        targetDisconnected: disconnected,
        boundInputField: null,
        boundInputNodeRef: null,
        files: [],
      };
    }
    const files = Array.from(node.files ?? []).map((entry) => ({
      name: entry.name,
      size: entry.size,
    }));
    const held = files.some(
      (entry) => entry.name.toLowerCase() === expectedName.toLowerCase(),
    );
    return {
      heldInInput: held,
      targetDisconnected: disconnected,
      boundInputField: node.name || node.id || null,
      boundInputNodeRef: node.getAttribute("data-nestor-control-ref"),
      files,
    };
  };
  try {
    if ("evaluateAll" in input) {
      return await input.evaluateAll(([node], expectedName) => {
        if (!node || !node.isConnected) {
          return {
            heldInInput: false,
            targetDisconnected: true,
            boundInputField: null,
            boundInputNodeRef: null,
            files: [],
          };
        }
        if (!(node instanceof HTMLInputElement) || node.type !== "file") {
          return {
            heldInInput: false,
            targetDisconnected: false,
            boundInputField: null,
            boundInputNodeRef: null,
            files: [],
          };
        }
        const files = Array.from(node.files ?? []).map((entry) => ({
          name: entry.name,
          size: entry.size,
        }));
        const held = files.some(
          (entry) => entry.name.toLowerCase() === expectedName.toLowerCase(),
        );
        return {
          heldInInput: held,
          targetDisconnected: false,
          boundInputField: node.name || node.id || null,
          boundInputNodeRef: node.getAttribute("data-nestor-control-ref"),
          files,
        };
      }, fileName);
    }
    return await input.evaluate(inspect, fileName);
  } catch {
    return {
      heldInInput: false,
      targetDisconnected: true,
      boundInputField: null,
      boundInputNodeRef: null,
      files: [],
    };
  }
}

export function fileListChangedToHold(
  before: InputFileSnapshot,
  after: InputFileSnapshot,
  file: ApplyUploadFile,
): boolean {
  const lowerName = file.name.toLowerCase();
  const afterHas = after.some(
    (entry) => entry.name.toLowerCase() === lowerName,
  );
  if (!afterHas) return false;
  const beforeSameExact = before.filter(
    (entry) =>
      entry.name.toLowerCase() === lowerName &&
      entry.size === file.bytes.byteLength,
  ).length;
  const afterSameExact = after.filter(
    (entry) =>
      entry.name.toLowerCase() === lowerName &&
      entry.size === file.bytes.byteLength,
  ).length;
  if (afterSameExact !== beforeSameExact) return true;
  if (before.length !== after.length) return true;
  return before.some(
    (entry, index) =>
      after[index]?.name.toLowerCase() !== entry.name.toLowerCase() ||
      after[index]?.size !== entry.size,
  );
}

export const outcomeOf = (
  methodUsed: "input" | "chooser",
  state: Awaited<ReturnType<typeof readPostInputState>>,
): AttachFileOutcome => ({
  methodUsed,
  heldInInput: state.heldInInput,
  fileStateChanged: state.heldInInput,
  targetDisconnected: state.targetDisconnected,
  boundInputField: state.boundInputField,
  boundInputNodeRef: state.boundInputNodeRef,
});
