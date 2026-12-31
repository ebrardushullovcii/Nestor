import {
  type CandidateReusableAnswer,
  type JobFinderActivityControl,
} from "@nestor/contracts";
import type {
  JobFinderAiClient,
  ResumeVisionProvider,
} from "@nestor/ai-providers";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { JobFinderRepository } from "@nestor/db";
import type { JobSitesStore } from "@nestor/db/job-store";

import { type AiAccessWatch } from "../shared/ai-access-watch";

import type { JobFinderDocumentManager } from "../shared/workspace-service-contracts";

export interface ProfileServiceOptions {
  repository: JobFinderRepository;
  aiClient: JobFinderAiClient;
  /** The AI account's state; the app's own unless a test supplies one. */
  aiAccess?: AiAccessWatch;
  visionProvider?: ResumeVisionProvider;
  browserRuntime: BrowserSessionRuntime;
  documentManager: JobFinderDocumentManager;
  jobSites?: JobSitesStore;
  readSavedAnswers?: () => readonly CandidateReusableAnswer[];
  hasRunJobSearch?: () => boolean;
  /** Jobs whose resume is approved, to tell which ones an edit sent back. */
  approvedResumeJobIds?: () => string[];
  /** Called after the pause changes, so the host's browser and Apply follow it. */
  onActivityControlChanged?: (control: JobFinderActivityControl) => void;
  /**
   * A person starting browser work by hand, such as Check site: the host
   * lets its browser open again after the person closed it.
   */
  onExplicitUserStart?: () => void | Promise<void>;
  /**
   * Site sign-ins the person owes: a site check that stops at a sign-in page
   * asks for one in Needs you, and a check that gets through settles it.
   */
  sourceAccess?: {
    request(sourceId: number, prompt: string): unknown;
    complete(sourceId: number): unknown;
  };
}
