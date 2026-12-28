import { ImageOff, X, FileText } from "lucide-react";
import {
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { LiveFile } from "@nestor/contracts";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentMedia,
  AttachmentTrigger,
  AttachmentContent,
  AttachmentTitle,
} from "@renderer/components/ui/attachment";
import { Dialog } from "@renderer/components/ui/dialog";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { pressed } from "./pressed";
import { useObjectUrl } from "./use-object-url";

export type RemoveEvent =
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
            <X className="size-3" />
          </span>
        </AttachmentAction>
      </HintTip>
    </AttachmentActions>
  );
}

/** A picture sent, waiting, attached or saved: press it to see it large. */
export function PictureTile({
  file,
  name,
  className,
  remove,
  footer,
}: {
  /** Null when it couldn’t be read, undefined while it is read. */
  file: Blob | null | undefined;
  name: string;
  className: string;
  remove?: { label: string; run: (event: RemoveEvent) => void };
  /** Below the large picture. */
  footer?: ReactNode;
}) {
  const url = useObjectUrl(file ?? null);
  const [broken, setBroken] = useState(false);
  const [open, setOpen] = useState(false);
  const failed = broken || file === null;
  const label = failed ? "Cannot preview " + name : "Enlarge " + name;
  return (
    <Attachment
      role="listitem"
      orientation="tile"
      state={failed ? "error" : url ? "done" : "processing"}
      className={className}
    >
      <AttachmentMedia variant="image" className="*:[img]:object-contain">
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
            className="size-full min-h-0"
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
          footer={footer}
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

/** A file whose words go, or went, with a question. */
export function FileChip({
  file: { name, cut },
  remove,
}: {
  file: Pick<LiveFile, "name" | "cut">;
  remove?: { label: string; run: (event: RemoveEvent) => void };
}) {
  return (
    <Attachment
      role="listitem"
      size="xs"
      // Sent, it stands back behind the question.
      className={cn(
        "max-w-56 min-w-0 flex-nowrap",
        !remove && "border-border bg-transparent",
      )}
    >
      <FileText className="size-4 shrink-0 text-muted-foreground" />
      <HintTip
        content={cut ? `${name}. Long file: only its beginning is sent` : name}
      >
        <AttachmentContent>
          <AttachmentTitle>{name}</AttachmentTitle>
        </AttachmentContent>
      </HintTip>
      {cut ? (
        <span className="shrink-0 text-muted-foreground">first part</span>
      ) : null}
      {remove ? (
        <AttachmentActions>
          <HintTip content={remove.label}>
            <AttachmentAction
              type="button"
              aria-label={remove.label}
              onClick={pressed(remove.run)}
            >
              <X />
            </AttachmentAction>
          </HintTip>
        </AttachmentActions>
      ) : null}
    </Attachment>
  );
}
