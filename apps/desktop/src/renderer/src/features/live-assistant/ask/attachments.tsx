import {
  LIVE_IMAGE_MAX_BYTES,
  type LiveDraftAttachments,
  type LiveFile,
  type LiveImageInput,
} from "@nestor/contracts";
import { Paperclip } from "lucide-react";
import {
  useCallback,
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  type RefObject,
} from "react";
import { Popover } from "radix-ui";
import { HintTip } from "@renderer/components/ui/tooltip";
import { AttachmentGroup } from "@renderer/components/ui/attachment";
import { InputGroupButton } from "@renderer/components/ui/input-group";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { useLiveValue } from "../state/live-store";
import { shortcutHint } from "../shared/shortcut-labels";
import { failureText } from "../shared/attempt";
import {
  FileChip,
  PictureTile,
  type RemoveEvent,
} from "../shared/attachment-tile";
import { toQuestion, useBackToQuestion } from "./cursor";

type DraftImage = { id: number; file: Blob; input: LiveImageInput };
type DraftFile = { id: number; read: LiveFile };
/** A picture, or the words of a file, waiting for the next question. */
export type Attached = DraftImage | DraftFile;
export const isImage = (one: Attached): one is DraftImage => "input" in one;
export const isFile = (one: Attached): one is DraftFile => "read" in one;
const hasDisplay = (attached: readonly Attached[]) =>
  attached.some((one) => isImage(one) && one.input.wholeDisplay);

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

const pictureFile = ({ bytes, mimeType }: LiveImageInput) =>
  // A copy: the event's bytes may be a view on a larger buffer.
  new Blob([new Uint8Array(bytes)], { type: mimeType });

type Shared = LiveDraftAttachments["attached"][number];
const toShared = (one: Attached): Shared =>
  isImage(one) ? { input: one.input } : { read: one.read };
const fromShared = (one: Shared, id: number): Attached =>
  "input" in one
    ? { id, input: one.input, file: pictureFile(one.input) }
    : { id, read: one.read };

/** The main window's chat box and the popup's hold the same, like their words. */
function useSharedAttachments(
  attached: Attached[],
  setAttached: (all: Attached[]) => void,
  newId: () => number,
) {
  const sessionId = useLiveValue((view) => view.session?.id);
  const remote = useLiveValue((view) => view.draftAttachments);
  const [source] = useState(() => crypto.randomUUID());
  /** What the other window has too. */
  const same = useRef(attached);
  useLayoutEffect(() => {
    if (!remote || remote.sessionId !== sessionId || remote.source === source)
      return;
    same.current = remote.attached.map((one) => fromShared(one, newId()));
    setAttached(same.current);
  }, [remote, sessionId, source, setAttached, newId]);
  useEffect(() => {
    if (!sessionId || same.current === attached) return;
    same.current = attached;
    void window.nestor.liveAssistant
      .shareAttachments({
        sessionId,
        source,
        attached: attached.map(toShared),
      })
      .catch(() => undefined);
  }, [attached, sessionId, source]);
}

/** What waits to be sent with the next question. */
export function useAttachments() {
  const [attached, setAttached] = useState<Attached[]>([]);
  const nextId = useRef(0);
  const newId = useCallback(() => nextId.current++, []);
  useSharedAttachments(attached, setAttached, newId);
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
          const one = await read(file, newId());
          setAttached((all) => [...all, one]);
        } catch (reason) {
          failed.push(failureText(reason));
        }
      if (failed.length) throw new Error(failed.join(" "));
    });
    queue.current = reading.catch(() => {});
    return reading.finally(() => setPending((count) => count - 1));
  }
  const add = useCallback(
    (input: LiveImageInput) =>
      setAttached((all) => [...all, fromShared({ input }, newId())]),
    [newId],
  );
  return { attached, setAttached, attach, add, reading: pending > 0 };
}

/** In words: "2 pictures", "1 file", "3 attachments". */
function countOf(attached: readonly Attached[]) {
  const { length } = attached;
  if (hasDisplay(attached))
    return length === 1 ? "Full display" : `Full display + ${length - 1}`;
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
  const [first] = props.attached;
  if (!first) return null;
  const single =
    props.attached.length === 1 && isImage(first) ? first.input : null;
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
      {hasDisplay(props.attached) ? (
        <span className="text-xs text-foreground-soft">Full display</span>
      ) : single ? (
        <HintTip content={single.name}>
          <span className="max-w-36 truncate text-xs text-foreground-soft">
            {single.name}
          </span>
        </HintTip>
      ) : null}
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

/** What is attached where there is no room to show it: press to see or remove it. */
export function AttachedSummary(props: Parameters<typeof AttachedRow>[0]) {
  const { attached } = props;
  const button = useRef<HTMLButtonElement>(null);
  const back = useBackToQuestion();
  if (!attached.length) return null;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          ref={button}
          type="button"
          size="xs"
          variant="soft"
          className="hidden shrink-0 justify-self-start popup-tight:inline-flex popup-short:mb-0.5"
        >
          <Paperclip />
          {countOf(attached)}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label="Attached"
          onFocus={back.onFocus}
          onCloseAutoFocus={(event) => {
            // The last one was removed, and the button with it.
            if (!button.current) toQuestion();
            else back.onCloseAutoFocus(event);
          }}
          className={cn(POPOVER_SURFACE_CLASS, "static p-2")}
        >
          <AttachedRow {...props} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Files dropped anywhere on the chat around this box go into it. True while
 * some are held over it.
 */
export function useFileDrop(
  box: RefObject<HTMLElement | null>,
  drop: (files: File[]) => void,
) {
  const [over, setOver] = useState(false);
  const receive = useRef(drop);
  receive.current = drop;
  useEffect(() => {
    // The whole popup, or the answers in the main window.
    const zone = box.current?.closest<HTMLElement>(".call-popup, section");
    if (!zone) return;
    // Not once the call ends: the box can't send anything then.
    const takes = ({ dataTransfer }: DragEvent) =>
      !!dataTransfer?.types.includes("Files") &&
      !box.current?.matches(":disabled *");
    const holding = (event: DragEvent) => {
      if (!takes(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "copy";
      setOver(true);
    };
    const leaving = ({ relatedTarget }: DragEvent) => {
      if (!zone.contains(relatedTarget as Node | null)) setOver(false);
    };
    const dropped = (event: DragEvent) => {
      setOver(false);
      if (!takes(event)) return;
      event.preventDefault();
      receive.current([...event.dataTransfer!.files]);
    };
    zone.addEventListener("dragover", holding);
    zone.addEventListener("dragleave", leaving);
    zone.addEventListener("drop", dropped);
    return () => {
      zone.removeEventListener("dragover", holding);
      zone.removeEventListener("dragleave", leaving);
      zone.removeEventListener("drop", dropped);
    };
  }, [box]);
  return over;
}
