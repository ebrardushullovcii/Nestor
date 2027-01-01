import type { ApplyFormObservation } from "../types";
import {
  fileNameMatchesInText,
  textShowsFileNamePositively,
} from "./file-names-in-text";
import type {
  UploadEvidenceOptions,
  FileControl,
} from "../form-state/field-answers";

/**
 * Snapshot taken right before replacing an already-retained attachment with a
 * different document that shares the exact same filename, so an unchanged
 * nearby chip or stale input state cannot falsely confirm the replacement.
 */
export interface SameNameReplacementBaseline {
  uiText: string;
  inputFileSizes: readonly number[];
  acceptedUploadCount: number;
  controlRequestCount: number;
}

/** Current evidence about the file for review, independent of finishing or sending. */
export function observedAttachmentState(
  observation: ApplyFormObservation,
  fileName: string,
  control: FileControl | undefined,
  options?: { sameNameReplacementBaseline?: SameNameReplacementBaseline },
): "retained" | "rejected" | "unconfirmed" {
  const upload = control?.upload;
  const sameName = (name: string | undefined) =>
    name?.toLowerCase() === fileName.toLowerCase();
  const network =
    (sameName(upload?.selectedFileName ?? upload?.fileName)
      ? upload?.network
      : undefined) ??
    observation.uploads?.filter((file) => sameName(file.fileName)).at(-1)
      ?.network;
  if (
    network === "rejected" ||
    upload?.ariaInvalid ||
    upload?.error ||
    observation.validationErrors.some((error) =>
      fileNameMatchesInText(error, fileName, {
        allowTruncated: true,
        allowServerRenamed: true,
      }),
    )
  )
    return "rejected";
  if (
    (upload?.fileName && !sameName(upload.fileName)) ||
    (upload?.inputFiles?.length &&
      !upload.inputFiles.some((file) => sameName(file.name)))
  )
    return "unconfirmed";

  const uiText = upload ? `${upload.described}\n${upload.nearby}` : "";
  const uiShowsPositive = Boolean(
    upload &&
    textShowsFileNamePositively(uiText, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
      excludeInProgress: true,
    }),
  );
  const uiShowsInProgress = Boolean(
    upload &&
    !uiShowsPositive &&
    textShowsFileNamePositively(uiText, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
      excludeInProgress: false,
    }),
  );
  const uiShowsNegative = Boolean(
    upload &&
    !uiShowsPositive &&
    !uiShowsInProgress &&
    fileNameMatchesInText(uiText, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
    }),
  );
  if ((uiShowsInProgress || uiShowsNegative) && network !== "accepted") {
    return "unconfirmed";
  }

  const baseline = options?.sameNameReplacementBaseline;
  if (baseline) {
    const acceptedCountNow =
      observation.uploads?.filter(
        (file) => sameName(file.fileName) && file.network === "accepted",
      ).length ?? 0;
    const controlAcceptedFresh =
      upload?.network === "accepted" &&
      (acceptedCountNow > baseline.acceptedUploadCount ||
        (upload.requests?.length ?? 0) > baseline.controlRequestCount ||
        (baseline.acceptedUploadCount === 0 &&
          baseline.controlRequestCount === 0));
    const freshAccepted =
      network === "accepted" &&
      (acceptedCountNow > baseline.acceptedUploadCount || controlAcceptedFresh);
    const matchingSizesNow = (upload?.inputFiles ?? [])
      .filter((file) => sameName(file.name))
      .map((file) => file.size);
    const freshInputFiles =
      network !== "pending" &&
      network !== "unconfirmed" &&
      matchingSizesNow.length > 0 &&
      (baseline.inputFileSizes.length === 0 ||
        matchingSizesNow.length !== baseline.inputFileSizes.length ||
        matchingSizesNow.some(
          (size, idx) => size !== baseline.inputFileSizes[idx],
        ));
    const freshNearby =
      network !== "pending" && uiShowsPositive && uiText !== baseline.uiText;
    return freshAccepted || freshInputFiles || freshNearby
      ? "retained"
      : "unconfirmed";
  }

  if (
    network === "accepted" ||
    (network !== "pending" &&
      network !== "unconfirmed" &&
      (sameName(upload?.fileName) ||
        upload?.inputFiles?.some((file) => sameName(file.name)))) ||
    (network !== "pending" && uiShowsPositive)
  )
    return "retained";
  return "unconfirmed";
}

export type ObservedAttachmentLifecycle = {
  state: "retained" | "rejected" | "unconfirmed";
  /** True when the control still holds the file or an active upload is in progress. */
  presentInControl: boolean;
  /** Live non-retained upload status, tracked separately from file-cleared resets. */
  uploadStatus: "pending" | "rejected" | "unconfirmed" | null;
  error?: string;
};

/**
 * Inspect whether an attempted file is retained, still present/in-flight, rejected,
 * or genuinely cleared from the control.
 */
export function observedAttachmentLifecycle(
  observation: ApplyFormObservation,
  fileName: string,
  control: FileControl | undefined,
  options?: { sameNameReplacementBaseline?: SameNameReplacementBaseline },
): ObservedAttachmentLifecycle {
  const state = observedAttachmentState(
    observation,
    fileName,
    control,
    options,
  );
  const upload = control?.upload;
  const sameName = (name: string | undefined) =>
    name?.toLowerCase() === fileName.toLowerCase();
  const network =
    (sameName(upload?.selectedFileName ?? upload?.fileName)
      ? upload?.network
      : undefined) ??
    observation.uploads?.filter((file) => sameName(file.fileName)).at(-1)
      ?.network;
  const replacedByOtherFile =
    Boolean(upload?.fileName && !sameName(upload.fileName)) ||
    Boolean(
      upload?.inputFiles?.length &&
      !upload.inputFiles.some((file) => sameName(file.name)),
    );
  const uiText = upload ? `${upload.described}\n${upload.nearby}` : "";
  const uiShowsPositive = Boolean(
    upload &&
    textShowsFileNamePositively(uiText, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
      excludeInProgress: true,
    }),
  );
  const uiShowsInProgress = Boolean(
    upload &&
    !uiShowsPositive &&
    textShowsFileNamePositively(uiText, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
      excludeInProgress: false,
    }),
  );
  const inInputOrUi =
    !replacedByOtherFile &&
    Boolean(
      sameName(upload?.fileName) ||
      upload?.inputFiles?.some((file) => sameName(file.name)) ||
      uiShowsPositive ||
      uiShowsInProgress,
    );
  const presentInControl =
    state === "retained" ||
    inInputOrUi ||
    (!replacedByOtherFile && network === "pending");
  const uploadStatus =
    state === "rejected"
      ? "rejected"
      : !replacedByOtherFile && (network === "pending" || uiShowsInProgress)
        ? "pending"
        : state === "unconfirmed" && presentInControl
          ? "unconfirmed"
          : null;
  return {
    state,
    presentInControl,
    uploadStatus,
    ...(upload?.error ? { error: upload.error } : {}),
  };
}

export type FileUploadProblem = {
  control: FileControl;
  state: "rejected" | "unconfirmed" | "uploading";
  rule: string;
};

export function retainedForFormSubmission(control: FileControl): boolean {
  const upload = control.upload;
  return (
    control.kind === "file" &&
    upload?.formSubmits === true &&
    !!upload.fileName &&
    upload.fileName === upload.selectedFileName &&
    upload.fileSize !== undefined &&
    upload.fileSize === upload.selectedFileSize
  );
}

/** A selected local file is not evidence that the site accepted its upload. */
export function fileUploadProblems(
  observation: ApplyFormObservation,
  options: UploadEvidenceOptions = {},
): FileUploadProblem[] {
  void options;
  return observation.controls.flatMap<FileUploadProblem>((control) => {
    const state = control.upload?.network;
    if (state === "rejected" || state === "unconfirmed")
      return [{ control, state, rule: "upload request observation" }];
    if (state === "pending")
      return [
        {
          control,
          state: "uploading" as const,
          rule: "upload request in progress",
        },
      ];
    return [];
  });
}
