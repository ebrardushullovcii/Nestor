import type { ApplicationAttachmentReceipt } from "@nestor/contracts";
import type { OwnBrowserAuxiliaryHandoffSnapshot } from "../tabs/own-browser-handoff";
import type { EmployerAuxiliarySendSnapshot } from "../sends/employer-auxiliary-send";
import type { PrimarySendSnapshot } from "../sends/pre-action-snapshots";
import type {
  ApplyAgentResult,
  ApplyFormControl,
  ApplyFormObservation,
} from "../types";
import type { AuxiliaryTabFormState } from "../tabs/tab-form";
import { isSameAuxiliaryApplicationRoute } from "../tabs/tab-upload-state";

const STORED_RESUME_FIELD_RE = /\b(?:resume|cv|curriculum\s+vitae)\b/iu;
const STORED_RESUME_VALUE_RE = /\.(?:pdf|docx?|rtf|odt)\b/iu;
const OPAQUE_OR_URL_LABEL_RE =
  /(?:https?:\/\/|data:|blob:|javascript:|[?#=]|\/[a-z0-9_-]+\/|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|^[a-z0-9_-]{32,}$)/iu;

function sanitizeStoredResumeLabel(
  raw: string,
  fieldLabel: string,
  isPrivateValue?: (value: string, fieldLabel?: string) => boolean,
  redactText?: (text: string) => string,
): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 200) return undefined;
  if (OPAQUE_OR_URL_LABEL_RE.test(trimmed)) return undefined;
  if (isPrivateValue?.(trimmed, fieldLabel)) return undefined;
  const cleaned = (redactText ? redactText(trimmed) : trimmed).trim();
  if (!cleaned || cleaned !== trimmed) return undefined;
  return cleaned;
}

/**
 * Derive truthful attachment receipt metadata for a submission snapshot so
 * stored-profile / quick-apply submits with no file upload input are cleanly
 * distinguished from verified file uploads and from unconfirmed uploads.
 * Never synthesizes an upload attachment.
 */
export function buildAttachmentReceipt(input: {
  savedResume?: string | undefined;
  attachments: readonly ApplyAgentResult["attachments"][number][];
  filled?: readonly ApplyAgentResult["filled"][number][] | undefined;
  observation?: ApplyFormObservation | null | undefined;
  includeControl?: ((control: ApplyFormControl) => boolean) | undefined;
  isPrivateValue?:
    | ((value: string, fieldLabel?: string) => boolean)
    | undefined;
  redactText?: ((text: string) => string) | undefined;
  fileInputObserved: boolean;
  uploadsAttempted: number;
}): ApplicationAttachmentReceipt {
  const {
    attachments,
    filled,
    observation,
    includeControl,
    isPrivateValue,
    redactText,
    fileInputObserved,
  } = input;
  const uploadsAttempted = Math.max(0, input.uploadsAttempted);
  // Some boards show the included file in a read-only preview. The model
  // supplies that evidence at Send. It never proves a local file hash.
  if (input.savedResume) {
    const label = sanitizeStoredResumeLabel(
      input.savedResume,
      "Saved resume",
      isPrivateValue,
      redactText,
    );
    return {
      mode: "stored_profile",
      ...(label ? { selectedResumeLabel: label } : {}),
      fileInputObserved,
      uploadsAttempted,
    };
  }
  if (attachments.length > 0) {
    return {
      mode: "file_uploaded",
      fileInputObserved: true,
      uploadsAttempted: Math.max(uploadsAttempted, attachments.length),
    };
  }
  if (uploadsAttempted > 0) {
    return {
      mode: "upload_unconfirmed",
      fileInputObserved: true,
      uploadsAttempted,
    };
  }
  let selectedResumeLabel: string | undefined;
  for (const control of observation?.controls ?? []) {
    if (control.kind === "file" || control.disabled) continue;
    if (includeControl && !includeControl(control)) continue;
    const isChoice =
      control.kind === "radio" ||
      control.kind === "select" ||
      control.kind === "combobox";
    if (!isChoice) continue;
    const displayLabel =
      control.kind === "radio"
        ? control.checked
          ? control.label.trim()
          : ""
        : control.selectedOptionLabel.trim();
    const fallbackValue =
      !displayLabel && control.kind === "radio" && control.checked
        ? control.value.trim()
        : "";
    const choiceText = displayLabel || fallbackValue;
    if (!choiceText) continue;
    const prompt = `${control.groupLabel} ${control.label}`.trim();
    const isResumeChoice =
      (STORED_RESUME_FIELD_RE.test(prompt) &&
        !/^(?:none|no|upload|new|other|choose|select)\b/iu.test(choiceText)) ||
      (!prompt &&
        STORED_RESUME_VALUE_RE.test(choiceText) &&
        STORED_RESUME_FIELD_RE.test(choiceText));
    if (!isResumeChoice) continue;
    const safeLabel = sanitizeStoredResumeLabel(
      choiceText,
      prompt,
      isPrivateValue,
      redactText,
    );
    if (safeLabel) {
      selectedResumeLabel = safeLabel;
      break;
    }
  }
  if (!selectedResumeLabel) {
    for (const entry of filled ?? []) {
      const value = entry.answer.value.trim();
      if (!value) continue;
      const isChoice =
        entry.control === "radio" ||
        entry.control === "select" ||
        entry.control === "combobox";
      if (!isChoice) continue;
      const isResumeChoice =
        (STORED_RESUME_FIELD_RE.test(entry.label) &&
          !/^(?:none|no|upload|new|other|choose|select)\b/iu.test(value)) ||
        (!entry.label.trim() &&
          STORED_RESUME_VALUE_RE.test(value) &&
          STORED_RESUME_FIELD_RE.test(value));
      if (!isResumeChoice) continue;
      const safeLabel = sanitizeStoredResumeLabel(
        value,
        entry.label,
        isPrivateValue,
        redactText,
      );
      if (safeLabel) {
        selectedResumeLabel = safeLabel;
        break;
      }
    }
  }
  if (selectedResumeLabel) {
    return {
      mode: "stored_profile",
      selectedResumeLabel,
      fileInputObserved,
      uploadsAttempted: 0,
    };
  }
  if (!fileInputObserved) {
    return {
      mode: "no_file_input",
      fileInputObserved: false,
      uploadsAttempted: 0,
    };
  }
  return {
    mode: "upload_unconfirmed",
    fileInputObserved: true,
    uploadsAttempted: 0,
  };
}

export interface PrimaryUploadObservationTracker {
  observe(observation: ApplyFormObservation): void;
  recordUpload(origin: string | null | undefined): void;
  hasFileInput(origin: string | null | undefined, url?: string | null): boolean;
  uploadsAttempted(origin: string | null | undefined): number;
  buildReceipt(input: {
    savedResume?: string | undefined;
    observation: ApplyFormObservation;
    attachments: readonly ApplyAgentResult["attachments"][number][];
    filled?: readonly ApplyAgentResult["filled"][number][] | undefined;
    includeControl?: ((control: ApplyFormControl) => boolean) | undefined;
    isPrivateValue?:
      | ((value: string, fieldLabel?: string) => boolean)
      | undefined;
    redactText?: ((text: string) => string) | undefined;
  }): ApplicationAttachmentReceipt;
}

export function normalizeObservationRoute(
  url: string | null | undefined,
): string | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  const parsed = URL.parse(trimmed);
  if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  }
  return trimmed;
}

/**
 * Determine whether a file input was observed for the active form/route without
 * letting an unrelated route (e.g. a profile page) or a mounted off-form file
 * input excluded by `includeControl` taint a no-file-input modal.
 */
export function hasObservedFileInputForObservation(input: {
  observation: ApplyFormObservation;
  seenRoutes: ReadonlySet<string | null> | undefined;
  uploadsAttempted: number;
  includeControl?: ((control: ApplyFormControl) => boolean) | undefined;
  fallbackObserved?: boolean | undefined;
}): boolean {
  const {
    observation,
    seenRoutes,
    uploadsAttempted,
    includeControl,
    fallbackObserved,
  } = input;
  if (uploadsAttempted > 0) return true;
  const currentHasAnyFileInput = observation.controls.some(
    (control) => control.kind === "file",
  );
  const currentHasFileInput = observation.controls.some(
    (control) =>
      control.kind === "file" && (!includeControl || includeControl(control)),
  );
  if (currentHasFileInput) return true;
  const currentRoute = normalizeObservationRoute(observation.url);
  if (seenRoutes?.size) {
    return [...seenRoutes].some((seen) => {
      if (!seen || !currentRoute) return true;
      if (seen === currentRoute) {
        // If the file input is still mounted on this exact URL but excluded
        // from the sending form, do not treat it as belonging to the sending
        // form. If it was unmounted across a same-URL step, retain it.
        return !currentHasAnyFileInput || currentHasFileInput;
      }
      return isSameAuxiliaryApplicationRoute(seen, currentRoute);
    });
  }
  if (fallbackObserved) {
    return !currentHasAnyFileInput || currentHasFileInput;
  }
  return false;
}

export function createPrimaryUploadObservationTracker(): PrimaryUploadObservationTracker {
  const fileInputRoutesByOrigin = new Map<string, Set<string | null>>();
  const uploadsByOrigin = new Map<string, number>();
  const keyOf = (origin: string | null | undefined) => origin ?? "";
  return {
    observe(observation) {
      if (observation.controls.some((control) => control.kind === "file")) {
        const key = keyOf(observation.origin);
        let routes = fileInputRoutesByOrigin.get(key);
        if (!routes) {
          routes = new Set();
          fileInputRoutesByOrigin.set(key, routes);
        }
        routes.add(normalizeObservationRoute(observation.url));
      }
    },
    recordUpload(origin) {
      const key = keyOf(origin);
      uploadsByOrigin.set(key, (uploadsByOrigin.get(key) ?? 0) + 1);
    },
    hasFileInput(origin, url) {
      const key = keyOf(origin);
      if ((uploadsByOrigin.get(key) ?? 0) > 0) return true;
      const routes = fileInputRoutesByOrigin.get(key);
      if (!routes?.size) return false;
      if (url === undefined) return true;
      const currentRoute = normalizeObservationRoute(url);
      return [...routes].some(
        (seen) =>
          !seen ||
          !currentRoute ||
          seen === currentRoute ||
          isSameAuxiliaryApplicationRoute(seen, currentRoute),
      );
    },
    uploadsAttempted(origin) {
      return uploadsByOrigin.get(keyOf(origin)) ?? 0;
    },
    buildReceipt({
      savedResume,
      observation,
      attachments,
      filled,
      includeControl,
      isPrivateValue,
      redactText,
    }) {
      const key = keyOf(observation.origin);
      const uploadsAttempted = uploadsByOrigin.get(key) ?? 0;
      return buildAttachmentReceipt({
        savedResume,
        attachments,
        filled,
        observation,
        includeControl,
        isPrivateValue,
        redactText,
        fileInputObserved: hasObservedFileInputForObservation({
          observation,
          seenRoutes: fileInputRoutesByOrigin.get(key),
          uploadsAttempted,
          includeControl,
        }),
        uploadsAttempted,
      });
    },
  };
}

export function resolveFinalAttachmentReceipt(input: {
  submittedAuxiliarySnapshot: EmployerAuxiliarySendSnapshot | null;
  submittedPrimarySnapshot: PrimarySendSnapshot | null;
  useAuxiliaryHandoff: boolean;
  handoffAuxiliaryTabSnapshot: OwnBrowserAuxiliaryHandoffSnapshot | null;
  auxiliaryTabForms: ReadonlyMap<string, AuxiliaryTabFormState>;
  latestPrimaryObservation: ApplyFormObservation | null;
  primaryUploadTracker: PrimaryUploadObservationTracker;
  resolvedReviewAttachments: ApplyAgentResult["attachments"];
  resolvedReviewFilled: ApplyAgentResult["filled"];
  isPrivateValue?:
    | ((value: string, fieldLabel?: string) => boolean)
    | undefined;
  redactText?: ((text: string) => string) | undefined;
}): ApplicationAttachmentReceipt | undefined {
  const {
    submittedAuxiliarySnapshot,
    submittedPrimarySnapshot,
    useAuxiliaryHandoff,
    handoffAuxiliaryTabSnapshot,
    auxiliaryTabForms,
    latestPrimaryObservation,
    primaryUploadTracker,
    resolvedReviewAttachments,
    resolvedReviewFilled,
    isPrivateValue,
    redactText,
  } = input;
  if (submittedAuxiliarySnapshot?.attachmentReceipt) {
    return submittedAuxiliarySnapshot.attachmentReceipt;
  }
  if (submittedPrimarySnapshot?.attachmentReceipt) {
    return submittedPrimarySnapshot.attachmentReceipt;
  }
  if (useAuxiliaryHandoff && handoffAuxiliaryTabSnapshot) {
    const auxState = auxiliaryTabForms.get(handoffAuxiliaryTabSnapshot.tabId);
    const uploadsAttempted = auxState?.uploadsAttempted ?? 0;
    return buildAttachmentReceipt({
      attachments: resolvedReviewAttachments,
      filled: resolvedReviewFilled,
      observation: handoffAuxiliaryTabSnapshot.observation,
      isPrivateValue,
      redactText,
      fileInputObserved: hasObservedFileInputForObservation({
        observation: handoffAuxiliaryTabSnapshot.observation,
        seenRoutes: auxState?.fileInputRoutes,
        uploadsAttempted,
        fallbackObserved: auxState?.fileInputObserved,
      }),
      uploadsAttempted,
    });
  }
  if (latestPrimaryObservation) {
    return primaryUploadTracker.buildReceipt({
      observation: latestPrimaryObservation,
      attachments: resolvedReviewAttachments,
      filled: resolvedReviewFilled,
      isPrivateValue,
      redactText,
    });
  }
  return undefined;
}
