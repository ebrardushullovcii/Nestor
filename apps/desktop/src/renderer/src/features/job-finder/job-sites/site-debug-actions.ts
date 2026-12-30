import type { EditableSourceInstructionArtifact } from "@nestor/contracts";

export interface SiteDebugActions {
  isSourceDebugPending: (id: string) => boolean;
  isSourceInstructionPending: (id: string) => boolean;
  onRunSourceDebug: (id: string) => void;
  onSaveSourceInstructionArtifact: (
    id: string,
    artifact: EditableSourceInstructionArtifact,
  ) => void;
  /**
   * Checks these sites one after another, as Check sites above the list
   * does (Profile's bulk site check, with its progress and Stop).
   */
  onCheckSites?: ((targets: readonly SiteCheckTarget[]) => void) | undefined;
  /** A bulk site check is running; another waits for it to finish. */
  isSiteCheckRunning?: boolean | undefined;
}

export interface SiteCheckTarget {
  id: string;
  label: string;
}
