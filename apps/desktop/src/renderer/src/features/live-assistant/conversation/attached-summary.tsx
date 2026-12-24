import { Popover } from "radix-ui";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { useObjectUrl } from "../shell/use-object-url";
import { AttachedImages, type DraftImage } from "./image-attachments";

function First({ image }: { image: DraftImage }) {
  const url = useObjectUrl(image.file);
  return url ? (
    <img src={url} alt="" className="h-4 w-6 rounded-xs object-cover" />
  ) : null;
}

/** The attached pictures where there is no room for their tiles: press to see or remove them. */
export function AttachedSummary(props: Parameters<typeof AttachedImages>[0]) {
  const { images } = props;
  const [first] = images;
  if (!first) return null;
  const count = images.length;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          type="button"
          size="xs"
          variant="secondary"
          className="hidden shrink-0 gap-1 px-1 popup-tight:inline-flex"
          aria-label={count === 1 ? "1 picture" : count + " pictures"}
        >
          <First image={first} />
          {count > 1 ? count : null}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label="Attached pictures"
          className={cn(POPOVER_SURFACE_CLASS, "static p-2")}
        >
          <AttachedImages {...props} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
