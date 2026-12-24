import { HintTip } from "@renderer/components/ui/tooltip";
import { shortcutHint } from "../settings/shortcut-labels";
import {
  LIVE_IMAGE_MAX_BYTES,
  type LiveFile,
  type LiveImageInput,
} from "@nestor/contracts";
import { Paperclip } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { AttachmentGroup } from "@renderer/components/ui/attachment";
import { InputGroupButton } from "@renderer/components/ui/input-group";
import { failureText } from "../shell/attempt";
import { FileChip } from "./file-chip";
import { PictureTile, type RemoveEvent } from "./picture-tile";

export type DraftImage = { id: number; file: Blob; input: LiveImageInput };
type DraftFile = { id: number; read: LiveFile };
/** A picture, or the words of a file, waiting for the next question. */
export type Attached = DraftImage | DraftFile;
export const isImage = (one: Attached): one is DraftImage => "input" in one;
export const isFile = (one: Attached): one is DraftFile => "read" in one;

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

async function read(file: File, id: number): Promise<Attached> {
  const { name, type, size } = file;
  if (!size) throw new Error(`${name} is empty.`);
  if (size > LIVE_IMAGE_MAX_BYTES)
    throw new Error(`${name} is too large. Attach up to 12 MB at a time.`);
  const bytes = new Uint8Array(
    await file.arrayBuffer().catch(() => {
      // A folder, or it went away meanwhile.
      throw new Error(`Couldn’t read ${name}.`);
    }),
  );
  if (!IMAGE_TYPES.has(type))
    return {
      id,
      read: await window.nestor.liveAssistant.readFile({ name, bytes }),
    };
  const mimeType = type as LiveImageInput["mimeType"];
  return {
    id,
    file,
    input: { name: name || "pasted-image.png", mimeType, bytes },
  };
}

/** What waits to be sent with the next question. */
export function useAttachments() {
  const [attached, setAttached] = useState<Attached[]>([]);
  const nextId = useRef(0);
  const [pending, setPending] = useState(0);
  const queue = useRef(Promise.resolve());
  function attach(files: readonly File[]) {
    if (!files.length) return Promise.resolve();
    setPending((count) => count + 1);
    // One after the other: in the order they were chosen, and never a whole
    // batch in memory at once.
    const reading = queue.current.then(async () => {
      const failed: string[] = [];
      for (const file of files)
        try {
          const one = await read(file, nextId.current++);
          setAttached((all) => [...all, one]);
        } catch (reason) {
          failed.push(failureText(reason));
        }
      if (failed.length) throw new Error(failed.join(" "));
    });
    queue.current = reading.catch(() => {});
    return reading.finally(() => setPending((count) => count - 1));
  }
  const add = useCallback((input: LiveImageInput) => {
    // A copy: the event's bytes may be a view on a larger buffer.
    const file = new Blob([new Uint8Array(input.bytes)], {
      type: input.mimeType,
    });
    setAttached((all) => [...all, { id: nextId.current++, file, input }]);
  }, []);
  return { attached, setAttached, attach, add, reading: pending > 0 };
}

/** In words: "2 pictures", "1 file", "3 attachments". */
export function countOf(attached: readonly Attached[]) {
  const { length } = attached;
  const kind = attached.every(isImage)
    ? "picture"
    : attached.every(isFile)
      ? "file"
      : "attachment";
  return `${length} ${kind}${length === 1 ? "" : "s"}`;
}

export function AttachedRow(props: {
  attached: readonly Attached[];
  onRemove: (id: number) => void;
}) {
  if (props.attached.length === 0) return null;
  return (
    <AttachmentGroup
      role="list"
      aria-label="Attached"
      className="max-h-32 flex-wrap items-center gap-2 overflow-y-auto px-0 pt-1.5 pb-0.5 popup-tight:hidden"
    >
      {props.attached.map((one) => {
        const { name } = isImage(one) ? one.input : one.read;
        const remove = {
          label: "Remove " + name,
          run(event: RemoveEvent) {
            // A keyboard stays in the row; a click has no place to keep.
            if (event.detail === 0) focusAfterRemoval(event.currentTarget);
            props.onRemove(one.id);
          },
        };
        return isImage(one) ? (
          <PictureTile
            key={one.id}
            file={one.file}
            name={name}
            // Shrinks with the popup.
            className="popup-compact:size-11 popup-small:size-8"
            remove={remove}
          />
        ) : (
          <FileChip key={one.id} file={one.read} remove={remove} />
        );
      })}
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

export function AttachButton(props: { onFiles: (files: File[]) => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={fileInput}
        hidden
        multiple
        type="file"
        onChange={(event) => {
          props.onFiles([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
      <HintTip
        content={shortcutHint(
          "Attach a picture, PDF, Word or text file. You can also paste or drop it",
          "CmdOrCtrl+V",
        )}
        side="top"
      >
        <InputGroupButton
          variant="ghost"
          size="icon-sm"
          aria-label="Attach a picture or file"
          onClick={() => fileInput.current?.click()}
        >
          <Paperclip />
        </InputGroupButton>
      </HintTip>
    </>
  );
}
