import type { RawApplyUpload } from "@nestor/contracts";
import type { CompanionCdpEvent } from "../companion-transport";

export interface CompanionSelectedFile {
  name: string;
  size: number;
  mimeType?: string | undefined;
  sequence: number;
}

export interface CompanionUploadEvidence {
  network: NonNullable<RawApplyUpload["network"]>;
  requests: NonNullable<RawApplyUpload["requests"]>;
}

export interface UploadCarrierRecord {
  sequence: number;
  completedAt: number | null;
  endpoint: string;
  url: string;
  carriesFile: boolean;
  isMultipart: boolean;
  names: string[];
  size: number | null;
  text: string;
  tokens: string[];
  mimeType: string | undefined;
  httpStatus: number | null;
  blocked: boolean;
  aborted: boolean;
  status: NonNullable<RawApplyUpload["network"]>;
  refusalBody?: unknown;
  pendingInspections: number;
  loadingFinished: boolean;
}

/** Everything CompanionNetwork remembers while the app runs. */
export class NetworkState {
  mutations = 0;
  mainDocumentStatus: number | null = null;
  inspectRequestPostData?: (
    requestId: string,
    sessionId?: string,
  ) => Promise<string | null>;
  inspectResponseBody?: (
    requestId: string,
    sessionId?: string,
  ) => Promise<string | null>;
  readonly listeners = new Set<(event: CompanionCdpEvent) => void>();
  sending = 0;
  uploadSequence = 0;
  uploadCompleted = 0;
  readonly selections: CompanionSelectedFile[] = [];
  readonly activeUploads = new Map<string, UploadCarrierRecord>();
  readonly uploadHistory: UploadCarrierRecord[] = [];
  readonly uploadWaiters = new Set<() => void>();
  readonly finishedRequests = new Set<string>();
  readonly finishWaiters = new Map<string, Set<() => void>>();
}
