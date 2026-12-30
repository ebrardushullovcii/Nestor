import type { ResumeWriterDeps, ResumeWriterInputs } from "./write-resume";
import type { JobStore } from "@nestor/db/job-store";
import type { JobFinderDocumentManager } from "../shared/workspace-service-contracts";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ReadDiscoveryPostingPage,
  ResumeRenderDocument,
} from "@nestor/contracts";
import type { AiAccessWatch } from "../shared/ai-access-watch";

export interface ResumeServiceDeps extends ResumeWriterDeps {
  store: JobStore;
  documentManager: ResumeWriterDeps["documentManager"] &
    Pick<JobFinderDocumentManager, "renderResumePreview">;
  /** The person's profile and settings, read fresh for each write. */
  readInputs(): Promise<ResumeWriterInputs>;
  /** Nestor's browser, where the model reads a posting the job lacks. */
  browserRuntime?: Pick<BrowserSessionRuntime, "runAgentDiscovery">;
  /** Optional HTTP reader for direct structured ATS JSON verification (defaults to createHttpPageReader). */
  readHttpPage?: ReadDiscoveryPostingPage;
  /** Optional readiness barrier before live browser posting verification runs. */
  waitForBrowserReady?: () => Promise<void>;
  /** Whether the AI account lets calls through; the app's own by default. */
  aiAccess?: AiAccessWatch;
  /** Optional live check for whether a job search is actively running (not parked). */
  isSearchActive?: () => boolean;
  /** Optional live check for whether an Apply wave is actively running. */
  isApplyActive?: () => boolean;
  /** Optional Apply activity push hook so waiting stages wake immediately when Apply drains. */
  onApplyActivityChange?: (listener: (active: boolean) => void) => () => void;
  /** Optional Word (.docx) writer for exporting a prepared resume document. */
  writeResumeDocx?: (
    renderDocument: ResumeRenderDocument,
    targetPath: string,
  ) => Promise<string>;
}
