import type { ApplyAgentResult } from "../types";
import {
  fileNameMatchesInText,
  textShowsFileNamePositively,
} from "../../page/file-names-in-text";
import {
  countPositiveNonEditableFileMentionsBySurface,
  type PositiveFileMentionCounts,
} from "../attachments/files-on-page";
import type { ObservedAttachmentLifecycle } from "../attachments/upload-state";
import type {
  ApplyFormControl,
  ApplyFormObservation,
} from "../../page/page-types";

export interface AuxiliaryTrackedAttachment {
  entry: ApplyAgentResult["attachments"][number];
  auxiliaryTabId?: string | undefined;
  controlKey?: string | undefined;
  baselineChipCount?: number | undefined;
  baselineChipCounts?: PositiveFileMentionCounts | undefined;
  sawVisibleEvidence?: boolean | undefined;
  nativeControlLabel?: string | undefined;
}

const POSTING_ID_QUERY_KEY_RE =
  /^(?:id|gh_jid|jid|job[_-]?id|job[_-]?listing(?:[_-]?id)?|listing[_-]?id|req(?:uisition)?(?:[_-]?id)?|posting(?:[_-]?id)?|position(?:[_-]?id)?|role(?:[_-]?id)?|opening(?:[_-]?id)?|vacancy(?:[_-]?id)?)$/iu;

const EXPLICIT_POSTING_ID_QUERY_KEY_RE =
  /^(?:gh_jid|jid|job[_-]?id|job[_-]?listing(?:[_-]?id)?|listing[_-]?id|req(?:uisition)?(?:[_-]?id)?|posting(?:[_-]?id)?|position(?:[_-]?id)?|role(?:[_-]?id)?|opening(?:[_-]?id)?|vacancy(?:[_-]?id)?)$/iu;

const WIZARD_STEP_SEGMENT_RE =
  /^(?:apply(?:[-_]?(?:methods?|manually))?|application(?:[-_]?(?:methods?|questions?))?|methods?|register|registration|sign[-_]?(?:up|in)|log[-_]?in|account|cv|resume|upload|parse|import|autofill|documents?|questions?|questionnaire|screening(?:[-_]?questions?)?|preliminary[-_]?questions?|additional[-_]?questions?|profile|candidate[-_]?profile|submit[-_]?profile|personal(?:[-_]?info(?:rmation)?)?|experience|work[-_]?history|background|education|review(?:[-_]?and[-_]?submit)?|summary|confirm(?:ation|ed)?|verify|submit(?:ted)?|complete(?:d)?|success|finish(?:ed)?|done|thank[-_]?you|thanks|step[-_]?\d*|new|form|start|details|additional|eeo|voluntary(?:[-_]?self[-_]?id(?:entification)?)?|self[-_]?id(?:entification)?|consent|disclosures?|acknowledg(?:e)?ments?|legal|privacy|attachments?)$/iu;

/**
 * Determine whether two URLs on an auxiliary tab belong to the same
 * application/posting route (allowing wizard step changes under the same
 * posting while rejecting moves to a different posting path or query ID).
 */
export function isSameAuxiliaryApplicationRoute(
  firstUrl: string | null | undefined,
  secondUrl: string | null | undefined,
): boolean {
  const a = URL.parse(firstUrl ?? "");
  const b = URL.parse(secondUrl ?? "");
  if (!a || !b || a.origin !== b.origin) return false;
  const postingParams = (url: URL) => {
    const out = new Map<string, string>();
    for (const [key, value] of url.searchParams.entries()) {
      const normalized = key.trim().toLowerCase();
      if (POSTING_ID_QUERY_KEY_RE.test(normalized) && value.trim()) {
        out.set(normalized, value.trim());
      }
    }
    return out;
  };
  const paramsA = postingParams(a);
  const paramsB = postingParams(b);
  let sharedExplicitPostingId = false;
  for (const [key, valA] of paramsA) {
    const valB = paramsB.get(key);
    if (valB !== undefined && valB !== valA) return false;
    if (
      valB === valA &&
      EXPLICIT_POSTING_ID_QUERY_KEY_RE.test(key) &&
      /\d/u.test(valA)
    ) {
      sharedExplicitPostingId = true;
    }
  }
  const pathA = a.pathname.replace(/\/+$/u, "") || "/";
  const pathB = b.pathname.replace(/\/+$/u, "") || "/";
  if (pathA === pathB) {
    if (paramsA.size !== paramsB.size) {
      for (const [key, val] of paramsA) {
        if (paramsB.get(key) !== val) return false;
      }
      for (const [key, val] of paramsB) {
        if (paramsA.get(key) !== val) return false;
      }
    }
    return true;
  }
  const idsA: string[] = pathA.match(/\d{3,}/gu) ?? [];
  const idsB: string[] = pathB.match(/\d{3,}/gu) ?? [];
  if (
    idsA.length > 0 &&
    idsB.length > 0 &&
    !idsA.some((id) => idsB.includes(id))
  ) {
    return false;
  }
  if (sharedExplicitPostingId) {
    const parentOf = (pathname: string) =>
      pathname.toLowerCase().split("/").filter(Boolean).slice(0, -1).join("/");
    if (parentOf(pathA) === parentOf(pathB)) {
      return true;
    }
  }
  const postingBase = (pathname: string) => {
    const segments = pathname.split("/").filter(Boolean);
    while (segments.length > 0) {
      const last = segments[segments.length - 1] ?? "";
      if (WIZARD_STEP_SEGMENT_RE.test(last)) {
        segments.pop();
        continue;
      }
      if (
        /^\d+$/u.test(last) &&
        segments.length >= 2 &&
        /^(?:step|page)$/iu.test(segments[segments.length - 2] ?? "")
      ) {
        segments.pop();
        segments.pop();
        continue;
      }
      break;
    }
    return segments.join("/").toLowerCase();
  };
  return postingBase(pathA) === postingBase(pathB);
}

export function sanitizeUploadPageUrl(
  rawUrl: string | null | undefined,
): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return undefined;
    }
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return undefined;
  }
}

/**
 * Evaluate live retention evidence for a single uploaded file inside an
 * auxiliary tab (such as webmail compose). Excludes editable message body text
 * and pre-existing inbox mentions via `baselineChipCount`, accepts visible
 * chips even when network upload state is `unconfirmed`, and stops trusting
 * historical `network === "accepted"` once previously visible evidence vanishes.
 */
export function observedAuxiliaryAttachmentLifecycle(
  observation: ApplyFormObservation,
  attempt: AuxiliaryTrackedAttachment,
  control: ApplyFormControl | undefined,
  otherOwnedControlKeys?: ReadonlySet<string>,
): ObservedAttachmentLifecycle {
  const fileName = attempt.entry.fileName;
  const sameName = (name: string | undefined) =>
    name?.toLowerCase() === fileName.toLowerCase();
  const controlMatchesFile = (candidate: ApplyFormControl) =>
    candidate.kind === "file" &&
    (sameName(candidate.upload?.fileName) ||
      candidate.upload?.inputFiles?.some((file) => sameName(file.name)) ||
      sameName(candidate.upload?.selectedFileName));
  const fallbackCandidates =
    control || attempt.controlKey
      ? []
      : observation.controls.filter(
          (candidate) =>
            controlMatchesFile(candidate) &&
            !(
              candidate.fileControlKey &&
              otherOwnedControlKeys?.has(candidate.fileControlKey)
            ),
        );
  const effectiveControl =
    control ??
    (fallbackCandidates.length === 1 ? fallbackCandidates[0] : undefined);
  const upload = effectiveControl?.upload;
  const ambiguousSameNameInOtherControl = Boolean(
    !effectiveControl &&
    observation.controls.some(
      (candidate) =>
        controlMatchesFile(candidate) &&
        ((attempt.controlKey !== undefined &&
          candidate.fileControlKey !== attempt.controlKey) ||
          (candidate.fileControlKey !== undefined &&
            otherOwnedControlKeys?.has(candidate.fileControlKey))),
    ),
  );
  const networkForFile =
    (sameName(upload?.selectedFileName ?? upload?.fileName)
      ? upload?.network
      : undefined) ??
    (ambiguousSameNameInOtherControl
      ? undefined
      : observation.uploads?.filter((file) => sameName(file.fileName)).at(-1)
          ?.network);
  const errorTargetsOtherFile = Boolean(
    (upload?.selectedFileName && !sameName(upload.selectedFileName)) ||
    (upload?.fileName && !sameName(upload.fileName)),
  );
  const controlErrorForFile =
    Boolean(upload?.ariaInvalid || upload?.error) && !errorTargetsOtherFile;
  const validationErrorForFile = observation.validationErrors.some((error) =>
    fileNameMatchesInText(error, fileName, {
      allowTruncated: true,
      allowServerRenamed: true,
    }),
  );
  if (
    networkForFile === "rejected" ||
    controlErrorForFile ||
    validationErrorForFile
  ) {
    return {
      state: "rejected",
      presentInControl: false,
      uploadStatus: "rejected",
      ...(controlErrorForFile && upload?.error ? { error: upload.error } : {}),
    };
  }
  if (networkForFile === "pending") {
    return {
      state: "unconfirmed",
      presentInControl: true,
      uploadStatus: "pending",
    };
  }
  const inInput = Boolean(
    sameName(upload?.fileName) ||
    upload?.inputFiles?.some((file) => sameName(file.name)),
  );
  const inNearby = Boolean(
    upload &&
    textShowsFileNamePositively(
      `${upload.described}\n${upload.nearby}`,
      fileName,
      {
        excludeInProgress: true,
        allowTruncated: true,
        allowServerRenamed: true,
      },
    ),
  );
  const chipCounts = countPositiveNonEditableFileMentionsBySurface(
    observation,
    fileName,
    { allowTruncated: true, allowServerRenamed: true },
  );
  const baseline = attempt.baselineChipCounts;
  const chipVisible = baseline
    ? chipCounts.body > baseline.body ||
      chipCounts.actions > baseline.actions ||
      chipCounts.links > baseline.links ||
      chipCounts.clickables > baseline.clickables ||
      chipCounts.summaryRows > baseline.summaryRows
    : chipCounts.max > (attempt.baselineChipCount ?? 0);
  const replacedInInput =
    Boolean(upload?.fileName && !sameName(upload.fileName)) ||
    Boolean(
      upload?.inputFiles?.length &&
      !upload.inputFiles.some((file) => sameName(file.name)),
    );
  if (chipVisible || inNearby || inInput) {
    attempt.sawVisibleEvidence = true;
  }
  if (chipVisible || inNearby) {
    return {
      state: "retained",
      presentInControl: true,
      uploadStatus: null,
    };
  }
  if (inInput) {
    if (networkForFile === "unconfirmed") {
      return {
        state: "unconfirmed",
        presentInControl: true,
        uploadStatus: "unconfirmed",
      };
    }
    return {
      state: "retained",
      presentInControl: true,
      uploadStatus: null,
    };
  }
  if (
    networkForFile === "accepted" &&
    !attempt.sawVisibleEvidence &&
    !replacedInInput
  ) {
    return {
      state: "retained",
      presentInControl: true,
      uploadStatus: null,
    };
  }
  return {
    state: "unconfirmed",
    presentInControl: false,
    uploadStatus: null,
  };
}
