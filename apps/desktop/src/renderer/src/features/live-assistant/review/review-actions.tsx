import { Download, Ellipsis, Trash2 } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { POPOVER_SURFACE_CLASS } from "@renderer/components/ui/popover";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/utils";
import { SureDialog } from "../shell/delete-button";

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

function MenuItem(props: { act: () => void; children: ReactNode }) {
  return (
    <DropdownMenu.Item
      onSelect={props.act}
      className="flex h-8 cursor-default items-center gap-2 rounded-(--radius-small) px-2 text-(length:--text-small) outline-none data-highlighted:bg-accent [&>svg]:size-4 [&>svg]:text-muted-foreground"
    >
      {props.children}
    </DropdownMenu.Item>
  );
}

/** What few people need, and what can't be taken back. */
function MoreActions(props: { exportJson: () => void; askDelete: () => void }) {
  return (
    <DropdownMenu.Root modal={false}>
      <HintTip content="More">
        <DropdownMenu.Trigger asChild>
          <Button size="icon-sm" variant="soft" aria-label="More">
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
          <MenuItem act={props.exportJson}>
            <Download /> Export JSON
          </MenuItem>
          <MenuItem act={props.askDelete}>
            <Trash2 /> Delete call…
          </MenuItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Export it as a file, or delete it. */
export function ReviewActions(props: {
  sessionId: string;
  onDelete: () => void;
  run: (action: () => Promise<unknown>) => void;
}) {
  const { run } = props;
  const [sure, ask] = useState(false);
  const exportAs = (format: "markdown" | "json") =>
    run(() =>
      window.nestor.liveAssistant
        .exportSession({ sessionId: props.sessionId, format })
        .then(download),
    );
  return (
    <div className="flex flex-wrap gap-2">
      <HintTip content="The whole call as text">
        <Button size="sm" variant="soft" onClick={() => exportAs("markdown")}>
          <Download /> Export text
        </Button>
      </HintTip>
      <MoreActions
        exportJson={() => exportAs("json")}
        askDelete={() => ask(true)}
      />
      <SureDialog
        title="Delete this call?"
        description="This deletes its transcript, answers, notes and pictures for good."
        sure="Delete call"
        open={sure}
        show={ask}
        act={() =>
          run(() =>
            window.nestor.liveAssistant
              .deleteSession(props.sessionId)
              .then(props.onDelete),
          )
        }
      />
    </div>
  );
}
