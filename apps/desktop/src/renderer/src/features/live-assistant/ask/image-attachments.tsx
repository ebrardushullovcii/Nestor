import type { LiveImageInput } from "@nestor/contracts";
import { ImagePlus, X } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@renderer/components/ui/button";

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_IMAGES = 4;

async function toImage(file: File): Promise<LiveImageInput> {
  return {
    name: file.name || "pasted-image.png",
    mimeType: file.type as LiveImageInput["mimeType"],
    bytes: new Uint8Array(await file.arrayBuffer()),
  };
}

/** Images waiting to be sent with the next question. */
export function useImages() {
  const [images, setImages] = useState<LiveImageInput[]>([]);
  const attach = async (files: readonly File[]) => {
    const added = await Promise.all(
      files.filter((file) => IMAGE_TYPES.has(file.type)).map(toImage),
    );
    setImages((current) => [...current, ...added].slice(0, MAX_IMAGES));
  };
  return { images, setImages, attach };
}

export function AttachedImages(props: {
  images: readonly LiveImageInput[];
  onRemove: (index: number) => void;
}) {
  if (props.images.length === 0) return null;
  return (
    <ul
      className="flex max-h-16 min-w-0 flex-wrap gap-1.5 overflow-y-auto"
      aria-label="Attached images"
    >
      {props.images.map((image, index) => (
        <li
          key={`${image.name}-${index}`}
          className="flex min-w-0 items-center gap-1 rounded-(--radius-small) border border-(--control-border) px-2 py-0.5 text-xs"
        >
          <span className="truncate">{image.name}</span>
          <button
            type="button"
            aria-label={`Remove ${image.name}`}
            onClick={() => props.onRemove(index)}
          >
            <X className="size-3" />
          </button>
        </li>
      ))}
    </ul>
  );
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
        onChange={(event) => props.onFiles([...(event.target.files ?? [])])}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Attach image"
        disabled={props.disabled}
        onClick={() => fileInput.current?.click()}
      >
        <ImagePlus />
      </Button>
    </>
  );
}
