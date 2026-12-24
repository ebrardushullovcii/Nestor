import { Download, Ellipsis, Trash2 } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";

function download(file: {
  fileName: string;
  mimeType: string;
  content: string;
}) {
  const url = URL.createObjectURL(
    new Blob([file.content], { type: file.mimeType }),
  );
  const link = Object.assign(document.createElement("a"), {
    href: url,
    download: file.fileName,
  });
  link.click();
  URL.revokeObjectURL(url);
}

/** What few people need. */
function MoreActions({ exportJson }: { exportJson: () => void }) {
  return (
    <DropdownMenu.Root modal={false}>
      <HintTip content="More">
        <DropdownMenu.Trigger asChild>
          <Button size="icon-sm" variant="outline" aria-label="More">
            <Ellipsis />
          </Button>
        </DropdownMenu.Trigger>
      </HintTip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className={cn(POPOVER_SURFACE_CLASS, "static min-w-48 p-1")}
        >
          <DropdownMenu.Item
            onSelect={exportJson}
            className="flex h-8 cursor-default items-center gap-2 rounded-(--radius-small) px-2 text-(length:--text-small) outline-none data-highlighted:bg-accent"
          >
            <Download className="size-4 text-muted-foreground" />
            Export JSON
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Export as a file, or delete after a second click. */
export function ReviewActions(props: {
  sessionId: string;
  onDelete: () => void;
  run: (action: () => Promise<unknown>) => void;
}) {
  const { run } = props;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const exportAs = (format: "markdown" | "json") =>
    run(() =>
      window.nestor.liveAssistant
        .exportSession({ sessionId: props.sessionId, format })
        .then(download),
    );
  return (
    <div className="flex flex-wrap gap-2">
      {/* First, so it grows away from the pointer when it asks again. */}
      <Button
        size="sm"
        variant={confirmDelete ? "destructive" : "ghost"}
        onClick={() =>
          confirmDelete
            ? run(() =>
                window.nestor.liveAssistant
                  .deleteSession(props.sessionId)
                  .then(props.onDelete),
              )
            : setConfirmDelete(true)
        }
      >
        <Trash2 /> {confirmDelete ? "Delete for good" : "Delete"}
      </Button>
      <HintTip content="The whole call as text">
        <Button
          size="sm"
          variant="outline"
          onClick={() => exportAs("markdown")}
        >
          <Download /> Export text
        </Button>
      </HintTip>
      <MoreActions exportJson={() => exportAs("json")} />
    </div>
  );
}
