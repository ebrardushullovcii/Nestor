import { Popover } from "radix-ui";
import { FileText } from "lucide-react";
import { useRef } from "react";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { cn } from "@renderer/lib/utils";
import { useObjectUrl } from "../shell/use-object-url";
import {
  AttachedRow,
  countOf,
  isImage,
  type Attached,
  type DraftImage,
} from "./attachments";
import { toQuestion, useBackToQuestion } from "./cursor";

function First({ image }: { image: DraftImage }) {
  const url = useObjectUrl(image.file);
  return url ? (
    <img src={url} alt="" className="h-4 w-6 rounded-xs object-cover" />
  ) : null;
}

const Sign = ({ first }: { first: Attached }) =>
  isImage(first) ? <First image={first} /> : <FileText />;

/** What is attached where there is no room to show it: press to see or remove it. */
export function AttachedSummary(props: Parameters<typeof AttachedRow>[0]) {
  const { attached } = props;
  const [first] = attached;
  const button = useRef<HTMLButtonElement>(null);
  const back = useBackToQuestion();
  if (!first) return null;
  const count = attached.length;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          ref={button}
          data-attached
          type="button"
          size="xs"
          variant="soft"
          className="hidden shrink-0 gap-1 px-1 popup-tight:inline-flex"
          aria-label={countOf(attached)}
        >
          <Sign first={first} />
          {count > 1 ? count : null}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label="Attached"
          onOpenAutoFocus={back.onOpenAutoFocus}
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
