import { HintTip } from "@renderer/components/ui/tooltip";
import { shortcutHint } from "../settings/shortcut-labels";
import { LIVE_IMAGE_MAX_BYTES, type LiveImageInput } from "@nestor/contracts";
import { ImageOff, ImagePlus, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTrigger,
} from "@renderer/components/ui/attachment";
import { InputGroupButton } from "@renderer/components/ui/input-group";
import { Dialog } from "@renderer/components/ui/dialog";

type DraftImage = { id: number; file: Blob; input: LiveImageInput };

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
      className="gap-2 px-0 pt-1.5 pb-0.5"
    >
      {props.images.map((image, index) => (
        <ImageTile
          key={image.id}
          image={image}
          remove={() => props.onRemove(index)}
        />
      ))}
    </AttachmentGroup>
  );
}

// Use the local file for both views. Its URL lives only as long as this attachment.
function ImageTile({
  image,
  remove,
}: {
  image: DraftImage;
  remove: () => void;
}) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const name = image.input.name;
  useEffect(() => {
    const source = URL.createObjectURL(image.file);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [image.file]);
  return (
    <Attachment
      role="listitem"
      orientation="tile"
      state={failed ? "error" : url ? "done" : "processing"}
      // Shrinks with the popup.
      className="popup-compact:size-11 popup-small:size-8"
    >
      <AttachmentMedia variant="image">
        {failed ? (
          <ImageOff className="size-4" />
        ) : url ? (
          <img
            src={url}
            loading="lazy"
            decoding="async"
            alt=""
            draggable={false}
            onError={() => setFailed(true)}
            className="size-full min-h-0 object-cover"
          />
        ) : null}
      </AttachmentMedia>
      <HintTip content={failed ? "Cannot preview " + name : name}>
        <AttachmentTrigger
          aria-label={failed ? "Cannot preview " + name : "Preview " + name}
          disabled={!url || failed}
          onClick={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key !== "Delete" && event.key !== "Backspace") return;
            event.preventDefault();
            focusAfterRemoval(event.currentTarget);
            remove();
          }}
        />
      </HintTip>
      <AttachmentActions>
        <RemoveImage name={name} remove={remove} />
      </AttachmentActions>
      {open ? (
        <Dialog
          open
          title={name}
          closeLabel="Close preview"
          className="max-w-4xl gap-2 p-3 [&_h2]:min-w-0 [&_h2]:truncate [&_h2]:text-sm"
          onClose={() => setOpen(false)}
        >
          <img
            src={url}
            alt={name}
            className="mx-auto max-h-[calc(100dvh-8rem)] max-w-full rounded-lg object-contain"
          />
        </Dialog>
      ) : null}
    </Attachment>
  );
}

/** A 16 px badge on the corner inside a 24 px target. */
function RemoveImage({ name, remove }: { name: string; remove: () => void }) {
  return (
    <HintTip content={"Remove " + name}>
      <AttachmentAction
        aria-label={"Remove " + name}
        onClick={(event) => {
          if (event.detail === 0) focusAfterRemoval(event.currentTarget);
          remove();
        }}
      >
        <span className="grid size-4 place-items-center rounded-full border border-(--control-border) bg-(--surface-panel) shadow-sm group-hover/attachment-action:bg-accent">
          <X className="size-2.5" strokeWidth={2.25} />
        </span>
      </AttachmentAction>
    </HintTip>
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

export function AttachImageButton(props: {
  disabled: boolean;
  onFiles: (files: File[]) => void;
}) {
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
          disabled={props.disabled}
          onClick={() => fileInput.current?.click()}
        >
          <ImagePlus />
        </InputGroupButton>
      </HintTip>
    </>
  );
}
