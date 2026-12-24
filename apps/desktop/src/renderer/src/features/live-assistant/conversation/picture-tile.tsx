import { ImageOff, X } from "lucide-react";
import { useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentMedia,
  AttachmentTrigger,
} from "@renderer/components/ui/attachment";
import { Dialog } from "@renderer/components/ui/dialog";
import { HintTip } from "@renderer/components/ui/tooltip";
import { pressed } from "../shell/pressed";
import { useObjectUrl } from "../shell/use-object-url";

type RemoveEvent =
  | MouseEvent<HTMLButtonElement>
  | KeyboardEvent<HTMLButtonElement>;

/** A 16 px badge on the corner inside a round 24 px target, so the middle stays the picture’s. */
function Remove(props: { label: string; run: (event: RemoveEvent) => void }) {
  return (
    <AttachmentActions className="rounded-full">
      <HintTip content={props.label}>
        <AttachmentAction
          type="button"
          aria-label={props.label}
          onClick={pressed(props.run)}
        >
          <span className="grid size-4 place-items-center rounded-full border border-(--control-border) bg-(--surface-panel) shadow-sm group-hover/attachment-action:bg-accent">
            <X className="size-2.5" strokeWidth={2.25} />
          </span>
        </AttachmentAction>
      </HintTip>
    </AttachmentActions>
  );
}

/** A picture sent, waiting or attached: press it to see it large. */
export function PictureTile({
  file,
  name,
  className,
  remove,
}: {
  /** Nothing when it couldn’t be read. */
  file: Blob | null;
  name: string;
  className: string;
  remove?: { label: string; run: (event: RemoveEvent) => void };
}) {
  const url = useObjectUrl(file);
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  const failed = broken || !file;
  const label = failed ? "Cannot preview " + name : "Enlarge " + name;
  return (
    <Attachment
      role="listitem"
      orientation="tile"
      state={failed ? "error" : url ? "done" : "processing"}
      className={className}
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
            onError={() => setBroken(true)}
            className="size-full min-h-0 object-cover"
          />
        ) : null}
      </AttachmentMedia>
      <HintTip content={failed ? label : name + " · Click to enlarge"}>
        <AttachmentTrigger
          aria-label={label}
          disabled={!url || failed}
          onClick={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key !== "Delete" && event.key !== "Backspace") return;
            if (!remove) return;
            event.preventDefault();
            remove.run(event);
          }}
        />
      </HintTip>
      {remove ? <Remove {...remove} /> : null}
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
