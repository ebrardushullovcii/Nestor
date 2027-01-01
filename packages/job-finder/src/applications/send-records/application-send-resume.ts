import { resolveSendResume } from "../../applying/documents/verified-upload-receipts";
import { loadVerifiedResumeBytes } from "@nestor/browser-runtime";
import type {
  ApplicationResumeArtifact,
  ApplicationRow,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";

export function createApplicationSendResume({
  applications,
}: {
  applications: ApplicationStore;
}) {
  const resumeForPress = (
    row: ApplicationRow,
    artifact: ApplicationResumeArtifact,
    attachments: Parameters<typeof resolveSendResume>[1],
  ) => {
    const { version, file } = resolveSendResume(
      artifact,
      attachments,
      (id, digest) =>
        applications.findResumeArtifact(row.id, id, row.attempt, digest),
    );
    return {
      version,
      loadBytes: () =>
        loadVerifiedResumeBytes({
          ...version,
          filePath: file.filePath,
          fileName: file.fileName,
          sha256: file.sha256,
        }),
    };
  };
  return { resumeForPress };
}
