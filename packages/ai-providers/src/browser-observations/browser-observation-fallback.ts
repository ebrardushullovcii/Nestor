import {
  AgentProviderStatusSchema,
  BrowserVisualAnalysisInputSchema,
  BrowserVisualObservationSetSchema,
  type AgentProviderStatus,
  type BrowserVisualAnalysisInput,
  type BrowserVisualObservationSet,
} from "@nestor/contracts";
import { createObservationSetId } from "./browser-observation-payload";

import type { BrowserVisualAnalysisProvider } from "./browser-observation-provider";

function buildDeterministicObservationSet(input: {
  analysisInput: BrowserVisualAnalysisInput;
  status: AgentProviderStatus;
  extraUncertainty?: readonly string[];
}): BrowserVisualObservationSet {
  const context = input.analysisInput.context;
  const visibleText = context.visibleTextSample ?? "";
  const normalizedText = visibleText.toLowerCase();
  const blockers = [
    /\blog\s?in\b|\bsign\s?in\b|\bauthentication\b/.test(normalizedText)
      ? "Visible text suggests a sign-in or authentication blocker."
      : null,
    /\bcaptcha\b|\bverify you are human\b|\bsecurity check\b/.test(
      normalizedText,
    )
      ? "Visible text suggests a bot-protection or manual verification blocker."
      : null,
  ].filter((value): value is string => Boolean(value));
  const visibleControls = [
    /\bsearch\b/.test(normalizedText)
      ? "Visible text includes a search control or search area."
      : null,
    /\bfilter\b/.test(normalizedText)
      ? "Visible text includes a filter control or filter area."
      : null,
    /\bshow all\b|\bview all\b/.test(normalizedText)
      ? "Visible text includes a show-all or view-all control."
      : null,
  ].filter((value): value is string => Boolean(value));
  const jobCardClues = [
    /\bjob\b|\brole\b|\bposition\b|\bopening\b/.test(normalizedText)
      ? "Visible text includes job, role, position, or opening language."
      : null,
  ].filter((value): value is string => Boolean(value));
  const applyPathClues = [
    /\bapply\b/.test(normalizedText)
      ? "Visible text includes apply-entry language."
      : null,
  ].filter((value): value is string => Boolean(value));
  const fieldControls = [
    /\bresume\b|\bcv\b/.test(normalizedText)
      ? "Visible text includes a resume or CV field/control clue."
      : null,
    /\bupload\b|\battach\b/.test(normalizedText)
      ? "Visible text includes an upload or attachment control clue."
      : null,
  ].filter((value): value is string => Boolean(value));
  const validationErrors = [
    /\brequired\b|\berror\b|\binvalid\b/.test(normalizedText)
      ? "Visible text includes required/error/invalid validation language."
      : null,
  ].filter((value): value is string => Boolean(value));
  const summary =
    blockers[0] ??
    visibleControls[0] ??
    jobCardClues[0] ??
    applyPathClues[0] ??
    fieldControls[0] ??
    validationErrors[0] ??
    "Deterministic visual fallback found no strong visual clue in the provided text sample.";

  return BrowserVisualObservationSetSchema.parse({
    id: createObservationSetId(input.analysisInput.snapshot.id),
    snapshotId: input.analysisInput.snapshot.id,
    observedAt: new Date().toISOString(),
    url: input.analysisInput.snapshot.url,
    purpose: input.analysisInput.snapshot.purpose,
    providerKind: input.status.kind,
    providerLabel: input.status.label,
    summary,
    blockers,
    visibleControls,
    jobCardClues,
    applyPathClues,
    fieldControls,
    validationErrors,
    recoveryNotes:
      input.analysisInput.snapshot.warnings.length > 0
        ? input.analysisInput.snapshot.warnings
        : [],
    uncertainty: [
      ...(input.extraUncertainty ?? []),
      input.analysisInput.snapshot.dataUrl
        ? "Deterministic fallback did not inspect image pixels; it used page text and runtime metadata only."
        : "No image data was available for visual analysis.",
    ],
  });
}

export function createDeterministicBrowserVisualAnalysisProvider(
  detail = "Built-in deterministic browser visual fallback summarizes page text and runtime metadata without reading image pixels.",
): BrowserVisualAnalysisProvider {
  const status = AgentProviderStatusSchema.parse({
    kind: "deterministic",
    role: "vision",
    ready: true,
    label: "Deterministic browser visual analysis",
    model: null,
    baseUrl: null,
    modelContextWindowTokens: null,
    reservedHeadroomTokens: null,
    requestTimeoutMs: null,
    detail,
  });

  return {
    getStatus() {
      return status;
    },
    analyzeBrowserVisualSnapshot(input) {
      const analysisInput = BrowserVisualAnalysisInputSchema.parse(input);
      return Promise.resolve(
        buildDeterministicObservationSet({ analysisInput, status }),
      );
    },
  };
}
