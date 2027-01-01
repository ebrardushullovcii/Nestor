import type { ResumeLevel } from "@nestor/contracts";
import type { Dispatch, SetStateAction } from "react";
import { FileText } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import type { useOriginalResumeFile } from "../original-resume";
import { CoverLetterToggle } from "../../cover-letter/shortlisted-cover-letter";

/**
 * Where the tabs would be while a job has no draft of its own: its letter,
 * and the imported file that is sent as it is.
 */
export function ResumeFileTools({
  jobId,
  letterReady,
  setExpandedReview,
  setLetterOpen,
  showLetter,
  letterSaved,
  level,
  pendingLevel,
  originalFile,
}: {
  jobId: number;
  letterReady: boolean;
  setExpandedReview: (value: string | null) => void;
  setLetterOpen: Dispatch<SetStateAction<boolean>>;
  showLetter: boolean;
  letterSaved: { jobId: number; saved: boolean } | null;
  level: ResumeLevel | null;
  pendingLevel: ResumeLevel | null;
  originalFile: ReturnType<typeof useOriginalResumeFile>;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {letterReady ? (
        <CoverLetterToggle
          onToggle={() => {
            setExpandedReview(null);
            setLetterOpen((open) => !open);
          }}
          open={showLetter}
          saved={letterSaved?.jobId === jobId && letterSaved.saved}
        />
      ) : null}
      {level === "original" && pendingLevel === null ? (
        // Original sends the imported file itself, so the file action
        // opens that file instead of drawing a PDF of it.
        <Button
          disabled={!originalFile.file}
          onClick={() => void originalFile.open()}
          size="toolbar"
          title={originalFile.file?.fileName}
          variant="ghost"
        >
          <FileText aria-hidden />
          Open file
        </Button>
      ) : null}
    </div>
  );
}
