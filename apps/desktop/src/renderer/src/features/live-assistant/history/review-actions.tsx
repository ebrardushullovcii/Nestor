import { Download, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@renderer/components/ui/button";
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
      <Button
        size="sm"
        variant="secondary"
        onClick={() => exportAs("markdown")}
      >
        <Download /> Markdown
      </Button>
      <Button size="sm" variant="secondary" onClick={() => exportAs("json")}>
        <Download /> JSON
      </Button>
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
    </div>
  );
}
