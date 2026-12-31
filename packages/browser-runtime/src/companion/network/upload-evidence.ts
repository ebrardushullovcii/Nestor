import { uploadRequestGroup } from "../../upload-request-group";
import type {
  NetworkState} from "./network-state";
import {
  type CompanionSelectedFile,
  type CompanionUploadEvidence,
  type UploadCarrierRecord
} from "./network-state";

export function rememberSelection(
  net: NetworkState,
  name: string,
  size: number,
  mimeType?: string,
): CompanionSelectedFile {
  const entry: CompanionSelectedFile = {
    name,
    size,
    ...(mimeType ? { mimeType } : {}),
    sequence: ++net.uploadSequence,
  };
  net.selections.push(entry);
  return entry;
}

export function forgetSelection(
  net: NetworkState,
  file: CompanionSelectedFile,
): void {
  const index = net.selections.indexOf(file);
  if (index !== -1) net.selections.splice(index, 1);
}

export function directCarrierMatchesFile(
  net: NetworkState,
  record: UploadCarrierRecord,
  file: CompanionSelectedFile,
): boolean {
  if (!record.carriesFile || record.sequence <= file.sequence) return false;
  const lower = file.name.toLowerCase();
  if (record.names.length > 0) return record.names.includes(lower);
  if (record.isMultipart) return false;
  if (record.size === null || file.size <= 0 || record.size !== file.size) {
    return false;
  }
  const fileMime = file.mimeType?.toLowerCase();
  return (
    !record.mimeType ||
    !fileMime ||
    record.mimeType === fileMime ||
    record.mimeType === "application/octet-stream"
  );
}

export function correlateRecords(
  net: NetworkState,
  file: CompanionSelectedFile,
): {
  carriers: UploadCarrierRecord[];
  mentions: UploadCarrierRecord[];
  group: UploadCarrierRecord[];
} {
  const records = net.uploadHistory.filter(
    (record) => record.sequence > file.sequence,
  );
  const lower = file.name.toLowerCase();
  return uploadRequestGroup(
    records,
    lower,
    (record) => directCarrierMatchesFile(net, record, file),
    (record) => record.names.length === 0 || record.names.includes(lower),
  );
}

export function uploadEvidence(
  net: NetworkState,
  file: CompanionSelectedFile,
): CompanionUploadEvidence | undefined {
  const { carriers, group } = correlateRecords(net, file);
  if (!group.length) return undefined;
  const requests = group.map((record) => ({
    endpoint: record.endpoint,
    status: record.httpStatus,
    blocked: record.blocked,
  }));
  if (
    group.some(
      (record) => record.status === "pending" || record.pendingInspections > 0,
    )
  ) {
    return { network: "pending", requests };
  }
  const order = (record: UploadCarrierRecord) => record.completedAt ?? 0;
  const lastCarrier = [...carriers].sort((a, b) => order(a) - order(b)).at(-1);
  if (lastCarrier?.status === "rejected") {
    return { network: "rejected", requests };
  }
  const after = lastCarrier ? order(lastCarrier) : 0;
  if (
    group.some(
      (record) =>
        record.status === "rejected" &&
        order(record) > after &&
        (record.carriesFile || !record.aborted),
    )
  ) {
    return { network: "rejected", requests };
  }
  if (lastCarrier?.status === "unconfirmed") {
    return { network: "unconfirmed", requests };
  }
  return lastCarrier ? { network: "accepted", requests } : undefined;
}

export async function waitForUploadSettle(
  net: NetworkState,
  file: CompanionSelectedFile,
  options: {
    startWaitMs: number;
    maxWaitMs: number;
    signal?: AbortSignal | undefined;
  },
): Promise<boolean> {
  const { startWaitMs, maxWaitMs, signal } = options;
  const waitStep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted || ms <= 0) {
        resolve();
        return;
      }
      const done = () => {
        clearTimeout(timer);
        net.uploadWaiters.delete(done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      net.uploadWaiters.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });

  const hasRelevant = () => {
    const { group } = correlateRecords(net, file);
    if (group.length > 0) return true;
    return net.uploadHistory.some(
      (record) =>
        record.sequence > file.sequence && record.pendingInspections > 0,
    );
  };
  const hasPending = () => {
    const { group } = correlateRecords(net, file);
    if (
      group.some(
        (record) =>
          record.status === "pending" || record.pendingInspections > 0,
      )
    ) {
      return true;
    }
    return net.uploadHistory.some(
      (record) =>
        record.sequence > file.sequence && record.pendingInspections > 0,
    );
  };

  const startDeadline = Date.now() + startWaitMs;
  while (!signal?.aborted && !hasRelevant()) {
    const remaining = startDeadline - Date.now();
    if (remaining <= 0) break;
    await waitStep(Math.min(remaining, 80));
  }
  if (signal?.aborted || !hasRelevant()) return false;

  const settleDeadline = Date.now() + maxWaitMs;
  let handoffDeadline: number | null = null;
  while (!signal?.aborted) {
    const remaining = settleDeadline - Date.now();
    if (remaining <= 0) break;
    if (hasPending()) {
      handoffDeadline = null;
      await waitStep(Math.min(remaining, 120));
      continue;
    }
    // Allow a brief presign -> storage PUT handoff gap when a mention has
    // resolved and handed out a URL/token before the carrier starts.
    const { carriers, mentions } = correlateRecords(net, file);
    if (
      carriers.length === 0 &&
      mentions.some((record) => record.status === "accepted")
    ) {
      handoffDeadline ??= Math.min(settleDeadline, Date.now() + 300);
      const handoffRemaining = handoffDeadline - Date.now();
      if (handoffRemaining <= 0) break;
      await waitStep(Math.min(handoffRemaining, 80));
      continue;
    }
    break;
  }
  if (!signal?.aborted && !hasPending() && uploadEvidence(net, file)) {
    // Allow React/ATS dropzone state to commit the completed chip/status text.
    await waitStep(25);
    return true;
  }
  return false;
}
