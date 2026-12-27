import type { LiveImageInput } from "@nestor/contracts";
import { useEffect, useMemo, useState } from "react";
import { AttachmentGroup } from "@renderer/components/ui/attachment";
import { cn } from "@renderer/lib/utils";
import { PictureTile } from "../shared/attachment-tile";

/**
 * Named on the tile, not as "every child" of its row: the popup would restyle
 * all its answers for that with each word that is written.
 */
const tileSize = (brief = false, index = 0) =>
  cn(
    "size-11 popup-short:size-8",
    brief && (index ? "popup-tight:hidden" : "popup-tight:size-8"),
  );
const WITHOUT = "Send without the picture";

/**
 * What the model was, or will be, shown with a question of the running call.
 * A saved call shows what was kept of them (`review/call-picture.tsx`).
 */
export function TurnImages({
  id,
  label,
  align,
  brief,
  remove,
}: {
  /** A turn, or the picture waiting with a suggestion. */
  id: string;
  /** Whose picture it is, in words beside it. */
  label: string;
  align: "start" | "end";
  /** Shares a line with buttons in a tight popup: one picture, no words. */
  brief?: boolean;
  /** Sends the waiting question without its picture. */
  remove?: () => void;
}) {
  const [images, setImages] = useState<readonly LiveImageInput[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void window.nestor.liveAssistant.readTurnImages(id).then(
      (sent) => live && setImages(sent),
      () => live && setFailed(true),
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
        className={cn(
          "min-h-11 shrink-0 gap-1.5 popup-short:min-h-8 popup-short:py-0",
          brief && "popup-tight:min-h-8 popup-tight:py-0",
          // Room for the cross on the corner, which adds no height.
          remove && "-mt-1.5 pt-1.5! pr-1.5",
        )}
      >
        {images.map((image, index) => (
          <SentImage
            key={index}
            image={image}
            name={
              "Picture" +
              (images.length > 1 ? ` ${index + 1} of ${images.length}` : "")
            }
            className={tileSize(brief, index)}
            {...(remove ? { remove } : {})}
          />
        ))}
        {failed && remove ? (
          <PictureTile
            file={null}
            name="picture"
            className={tileSize(brief)}
            remove={{ label: WITHOUT, run: remove }}
          />
        ) : null}
      </AttachmentGroup>
      <span className={cn("min-w-0", brief && "popup-tight:hidden")}>
        {failed ? label + ". Couldn’t show it." : label}
      </span>
    </div>
  );
}

function SentImage(props: {
  image: LiveImageInput;
  name: string;
  className: string;
  remove?: () => void;
}) {
  const { image, name, className, remove } = props;
  const file = useMemo(
    () => new Blob([new Uint8Array(image.bytes)], { type: image.mimeType }),
    [image],
  );
  return (
    <PictureTile
      file={file}
      name={name}
      className={className}
      {...(remove ? { remove: { label: WITHOUT, run: remove } } : {})}
    />
  );
}
