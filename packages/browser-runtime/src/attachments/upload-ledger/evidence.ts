import type { Page } from "playwright";
import type { RawApplyUpload } from "@nestor/contracts";
import { uploadRequestGroup } from "../../requests/upload-request-group";
import { type UploadRecord, type FileIdentity, ledgers } from "./ledger-state";
import { isApplicationSubmitRequest } from "../../requests/submit-requests";
import { refusesAttachment, isNonAttachmentFormRefusal } from "./refusals";

/** The server's word on one chosen file; the module comment has the rules. */
export function attachmentUploadEvidence(
  page: Page,
  file: Partial<FileIdentity>,
): Pick<RawApplyUpload, "network" | "requests"> | undefined {
  const records = ledgers
    .get(page)
    ?.filter(
      (record) =>
        !(record.request && isApplicationSubmitRequest(record.request)) &&
        (file.startedAfter === undefined ||
          (record.sequence ?? 0) > file.startedAfter),
    );
  const name = file.name?.trim().toLowerCase();
  if (!records || !name) return undefined;
  // A carrier is this file only by the permit's exact identity (field,
  // name, size, digest) when both sides have it, and by name otherwise;
  // never by size alone, which a cover letter can share.
  const isThisFile = (record: UploadRecord): boolean =>
    record.identity
      ? record.identity.name.toLowerCase() === name &&
        (file.sha256 === undefined ||
          (record.identity.sha256 === file.sha256 &&
            record.identity.size === file.size &&
            (file.field === undefined || record.identity.field === file.field)))
      : record.names.includes(name);
  const { carriers, group } = uploadRequestGroup(
    records,
    name,
    isThisFile,
    (record) => !record.identity || isThisFile(record),
  );
  if (!group.length) return undefined;
  const requests = group.map((record) => {
    return {
      endpoint: record.endpoint,
      status: record.httpStatus ?? null,
      blocked: record.blocked,
      ...(record.guardRefusal ? { guardRefusal: record.guardRefusal } : {}),
    };
  });
  const evidence = (network: NonNullable<RawApplyUpload["network"]>) => ({
    network,
    requests,
  });
  if (group.some((record) => record.status === "pending"))
    return evidence("pending");
  const order = (record: UploadRecord) => record.completedAt ?? 0;
  const lastCarrier = [...carriers]
    .sort((left, right) => order(left) - order(right))
    .at(-1);
  if (lastCarrier?.status === "rejected") return evidence("rejected");
  const after = lastCarrier ? order(lastCarrier) : 0;
  if (
    group.some(
      (record) =>
        record.status === "rejected" &&
        order(record) > after &&
        (record.carriesFile ||
          (!record.aborted &&
            (record.httpStatus === undefined ||
              record.blocked ||
              refusesAttachment(record.refusalBody, name) ||
              (record.httpStatus >= 400 &&
                !(
                  lastCarrier?.status === "accepted" &&
                  isNonAttachmentFormRefusal(record.refusalBody, name)
                ))))),
    )
  )
    return evidence("rejected");
  if (lastCarrier?.status === "unconfirmed") return evidence("unconfirmed");
  return lastCarrier ? evidence("accepted") : undefined;
}

export function attachmentUploadOutcome(
  page: Page,
  file: Partial<FileIdentity>,
): RawApplyUpload["network"] {
  return attachmentUploadEvidence(page, file)?.network;
}
