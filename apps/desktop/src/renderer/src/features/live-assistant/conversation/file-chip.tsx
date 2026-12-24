import type { LiveFile } from "@nestor/contracts";
import { FileText, X } from "lucide-react";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentTitle,
} from "@renderer/components/ui/attachment";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { pressed } from "../shell/pressed";
import type { RemoveEvent } from "./picture-tile";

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
