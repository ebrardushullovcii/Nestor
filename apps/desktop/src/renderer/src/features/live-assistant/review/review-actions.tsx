import { Download, Trash2 } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { DeleteButton } from "../shell/delete-button";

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

/** Export as a file, or delete it. */
export function ReviewActions(props: {
  sessionId: string;
  onDelete: () => void;
  run: (action: () => Promise<unknown>) => void;
}) {
  const { run } = props;
  const exportAs = (format: "markdown" | "json") =>
    run(() =>
      window.nestor.liveAssistant
        .exportSession({ sessionId: props.sessionId, format })
        .then(download),
    );
  return (
    <div className="flex flex-wrap gap-2">
      <HintTip content="The whole call as text">
        <Button
          size="sm"
          variant="outline"
          onClick={() => exportAs("markdown")}
        >
          <Download /> Export text
        </Button>
      </HintTip>
      <HintTip content="The whole call as data, for other programs">
        <Button size="sm" variant="ghost" onClick={() => exportAs("json")}>
          Export JSON
        </Button>
      </HintTip>
      <DeleteButton
        title="Delete this call?"
        description="This deletes its transcript, answers and notes for good."
        sure="Delete call"
        act={() =>
          run(() =>
            window.nestor.liveAssistant
              .deleteSession(props.sessionId)
              .then(props.onDelete),
          )
        }
      >
        <Trash2 /> Delete
      </DeleteButton>
    </div>
  );
}
