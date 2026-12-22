import { HintTip } from "@renderer/components/ui/tooltip";
import { shortcutHint } from "../settings/shortcut-labels";
import { LIVE_IMAGE_MAX_BYTES, type LiveImageInput } from "@nestor/contracts";
import { ImagePlus } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { AttachmentGroup } from "@renderer/components/ui/attachment";
import { InputGroupButton } from "@renderer/components/ui/input-group";
import { PictureTile } from "./picture-tile";

export type DraftImage = { id: number; file: Blob; input: LiveImageInput };

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

async function toImage(file: File): Promise<LiveImageInput> {
  return {
    name: file.name || "pasted-image.png",
    mimeType: file.type as LiveImageInput["mimeType"],
    bytes: new Uint8Array(await file.arrayBuffer()),
  };
}

/** Images waiting to be sent with the next question. */
export function useImages() {
  const [images, setImages] = useState<DraftImage[]>([]);
  const nextId = useRef(0);
  const [pending, setPending] = useState(0);
  const queue = useRef(Promise.resolve());
  function attach(files: readonly File[]) {
    const selected = files.filter((file) => IMAGE_TYPES.has(file.type));
    if (!selected.length) return Promise.resolve();
    if (selected.some((file) => file.size > LIVE_IMAGE_MAX_BYTES))
      return Promise.reject(new Error("Each image must be 12 MiB or smaller."));
    setPending((count) => count + 1);
    // Preserve selection order across successive pastes and avoid starting
    // a file read for every image in a large batch at once.
    const read = queue.current.then(async () => {
      const added: DraftImage[] = [];
      for (const file of selected)
        added.push({ id: nextId.current++, file, input: await toImage(file) });
      setImages((current) => [...current, ...added]);
    });
    queue.current = read.catch(() => {});
    return read.finally(() => setPending((count) => count - 1));
  }
  const add = useCallback((input: LiveImageInput) => {
    // A copy: the event's bytes may be a view on a larger buffer.
    const file = new Blob([new Uint8Array(input.bytes)], {
      type: input.mimeType,
    });
    setImages((all) => [...all, { id: nextId.current++, file, input }]);
  }, []);
  return { images, setImages, attach, add, reading: pending > 0 };
}

export function AttachedImages(props: {
  images: readonly DraftImage[];
  onRemove: (index: number) => void;
}) {
  if (props.images.length === 0) return null;
  return (
    <AttachmentGroup
      role="list"
      aria-label="Attached images"
      className="gap-2 px-0 pt-1.5 pb-0.5 popup-tight:hidden"
    >
      {props.images.map((image, index) => (
        <PictureTile
          key={image.id}
          file={image.file}
          name={image.input.name}
          // Shrinks with the popup.
          className="popup-compact:size-11 popup-small:size-8"
          remove={{
            label: "Remove " + image.input.name,
            run(event) {
              // A keyboard stays in the row; a click has no place to keep.
              if (event.detail === 0) focusAfterRemoval(event.currentTarget);
              props.onRemove(index);
            },
          }}
        />
      ))}
    </AttachmentGroup>
  );
}

function focusAfterRemoval(button: HTMLButtonElement) {
  const tile = button.closest('[data-slot="attachment"]');
  const sibling = tile?.nextElementSibling ?? tile?.previousElementSibling;
  const next =
    sibling?.querySelector<HTMLButtonElement>("button:not(:disabled)") ??
    button.form?.querySelector("textarea");
  next?.focus();
}

export function AttachImageButton(props: { onFiles: (files: File[]) => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={fileInput}
        hidden
        multiple
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={(event) => {
          props.onFiles([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
      <HintTip
        content={shortcutHint("Attach an image, or paste one", "CmdOrCtrl+V")}
        side="top"
      >
        <InputGroupButton
          variant="ghost"
          size="icon-sm"
          aria-label="Attach image"
          onClick={() => fileInput.current?.click()}
        >
          <ImagePlus />
        </InputGroupButton>
      </HintTip>
    </>
  );
}
