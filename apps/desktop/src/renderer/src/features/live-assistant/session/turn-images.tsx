import type { LiveImageInput } from "@nestor/contracts";
import { useEffect, useState, type ReactNode } from "react";
import {
  Attachment,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTrigger,
} from "@renderer/components/ui/attachment";
import { Dialog } from "@renderer/components/ui/dialog";
import { HintTip } from "@renderer/components/ui/tooltip";

/**
 * What the model was, or will be, shown with a question. Main holds the
 * pictures only during the call; history keeps just the count.
 */
export function TurnImages({
  id,
  label,
  align,
  children,
}: {
  /** A turn, or the picture waiting with a suggestion. */
  id: string;
  /** Whose picture it is, in words beside it. */
  label: string;
  align: "start" | "end";
  children?: ReactNode;
}) {
  const [images, setImages] = useState<readonly LiveImageInput[]>([]);
  useEffect(() => {
    let live = true;
    void window.nestor.liveAssistant.readTurnImages(id).then(
      (sent) => live && setImages(sent),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [id]);
  return (
    <div
      className={
        "flex min-w-0 items-center gap-2 text-xs text-foreground-soft" +
        (align === "end" ? " flex-row-reverse text-right" : "")
      }
    >
      <AttachmentGroup
        role="list"
        aria-label="Pictures"
        className="min-h-11 shrink-0 gap-1.5 popup-short:min-h-8 popup-short:py-0"
      >
        {images.map((image, index) => (
          <SentImage
            key={index}
            image={image}
            label={
              "Picture" +
              (images.length > 1 ? ` ${index + 1} of ${images.length}` : "")
            }
          />
        ))}
      </AttachmentGroup>
      <span className="min-w-0">{label}</span>
      {children}
    </div>
  );
}

function SentImage({ image, label }: { image: LiveImageInput; label: string }) {
  const [url, setUrl] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const source = URL.createObjectURL(
      new Blob([new Uint8Array(image.bytes)], { type: image.mimeType }),
    );
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [image]);
  return (
    <Attachment
      role="listitem"
      orientation="tile"
      state={url ? "done" : "processing"}
      className="size-11 popup-short:size-8"
    >
      <AttachmentMedia variant="image">
        {url ? (
          <img
            src={url}
            alt=""
            decoding="async"
            draggable={false}
            className="size-full min-h-0 object-cover"
          />
        ) : null}
      </AttachmentMedia>
      <HintTip content={label + " · Click to enlarge"} side="top" align="end">
        <AttachmentTrigger
          aria-label={"Enlarge " + label.toLowerCase()}
          onClick={() => setOpen(true)}
        />
      </HintTip>
      {open ? (
        <Dialog
          open
          title={label}
          closeLabel="Close preview"
          className="max-w-4xl gap-2 p-3 [&_h2]:text-sm"
          onClose={() => setOpen(false)}
        >
          <img
            src={url}
            alt={label}
            className="mx-auto max-h-[calc(100dvh-8rem)] max-w-full rounded-lg object-contain"
          />
        </Dialog>
      ) : null}
    </Attachment>
  );
}
