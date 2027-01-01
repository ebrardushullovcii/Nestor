import type { CompanionCdpEvent } from "./companion-transport";
import {
  type CompanionSelectedFile,
  type CompanionUploadEvidence,
  NetworkState,
} from "./network/network-state";
import {
  rememberSelection,
  forgetSelection,
  uploadEvidence,
  waitForUploadSettle,
} from "./network/upload-evidence";
import {
  type Watch,
  noteNetworkEvent,
  watchRequests,
} from "./network/watch-requests";

/** CDP request ids are scoped to a target and reused across redirects. */
export class CompanionNetwork extends NetworkState {
  rememberSelection(
    name: string,
    size: number,
    mimeType?: string,
  ): CompanionSelectedFile {
    return rememberSelection(this, name, size, mimeType);
  }

  forgetSelection(file: CompanionSelectedFile): void {
    return forgetSelection(this, file);
  }

  uploadEvidence(
    file: CompanionSelectedFile,
  ): CompanionUploadEvidence | undefined {
    return uploadEvidence(this, file);
  }

  waitForUploadSettle(
    file: CompanionSelectedFile,
    options: {
      startWaitMs: number;
      maxWaitMs: number;
      signal?: AbortSignal | undefined;
    },
  ): Promise<boolean> {
    return waitForUploadSettle(this, file, options);
  }

  event(event: CompanionCdpEvent, isMainFrame = true) {
    return noteNetworkEvent(this, event, isMainFrame);
  }

  watch(options: Watch) {
    return watchRequests(this, options);
  }
}
