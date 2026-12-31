import type { ApplyUploadFile } from "@nestor/contracts";
import type { ElementHandle } from "playwright";

export async function dispatchSyntheticDrop(
  zone: ElementHandle<Element>,
  file: ApplyUploadFile,
): Promise<{ dropDefaultPrevented: boolean; targetDisconnected: boolean }> {
  return zone.evaluate(
    (node, data) => {
      const transfer = new DataTransfer();
      transfer.items.add(
        new File([new Uint8Array(data.bytes)], data.name, {
          type: data.mimeType,
        }),
      );
      let dropDefaultPrevented = false;
      for (const type of ["dragenter", "dragover", "drop"]) {
        const event = new DragEvent(type, {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        });
        const notPrevented = node.dispatchEvent(event);
        if (type === "drop") {
          dropDefaultPrevented = !notPrevented || event.defaultPrevented;
        }
      }
      return {
        dropDefaultPrevented,
        targetDisconnected: !node.isConnected,
      };
    },
    {
      name: file.name,
      mimeType: file.mimeType,
      bytes: Array.from(file.bytes),
    },
  );
}
