import {
  getAiProviderPreset,
  type AiProviderControlState,
} from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { ArrowRight } from "lucide-react";
import { useEffect, useState } from "react";

type AiConnectionStatusKind =
  | "default_with_key"
  | "in_app"
  | "env"
  | "missing_credentials";

type AiConnectionStatusTone = "ready" | "warning";

interface AiConnectionPresentation {
  readonly kind: AiConnectionStatusKind;
  readonly tone: AiConnectionStatusTone;
  readonly summary: string;
  readonly actionLabel: string;
}

/**
 * Summarizes the active AI configuration in plain language without probing the
 * network or reading secrets. Even free models require a configured client.
 */
function describeAiConnectionState(
  state: AiProviderControlState,
  surface: "home" | "setup" = "home",
): AiConnectionPresentation {
  const writing = surface === "setup" ? state.writing : undefined;
  const effective = writing ?? state.effective;
  const providerLabel = getAiProviderPreset(effective.providerId).label;
  const model = effective.model.trim();
  const routeLabel = model ? `${providerLabel} (${model})` : providerLabel;
  if (writing) {
    return {
      kind: writing.hasApiKey ? "in_app" : "missing_credentials",
      tone: writing.hasApiKey ? "ready" : "warning",
      summary: writing.hasApiKey
        ? `Resume import uses ${routeLabel}.`
        : `Resume import needs an API key for ${routeLabel}. Add a key or change the writing model.`,
      actionLabel: "Settings › AI behavior",
    };
  }

  if (!state.effective.hasApiKey) {
    if (state.effective.source === "default") {
      return {
        kind: "missing_credentials",
        tone: "warning",
        summary: "AI needs setup. Choose a provider and add an API key.",
        actionLabel: "Settings › AI behavior",
      };
    }

    const sourceNote =
      state.effective.source === "in_app"
        ? "configured in Settings"
        : "configured from environment";

    if (!model && effective.providerId === "custom") {
      return {
        kind: "missing_credentials",
        tone: "warning",
        summary: `AI needs setup: ${providerLabel} is ${sourceNote} without a model or API key. Finish setup or switch providers in Settings › AI behavior.`,
        actionLabel: "Settings › AI behavior",
      };
    }

    return {
      kind: "missing_credentials",
      tone: "warning",
      summary: `AI needs an API key: ${routeLabel} is ${sourceNote} without an API key. Add a key or switch providers in Settings › AI behavior.`,
      actionLabel: "Settings › AI behavior",
    };
  }

  if (state.effective.source === "in_app") {
    const keyPhrase =
      state.effective.keySource === "keychain"
        ? "API key in OS keychain"
        : "API key from environment";
    return {
      kind: "in_app",
      tone: "ready",
      summary: `AI: ${routeLabel} — configured in Settings with ${keyPhrase}.`,
      actionLabel: "Settings › AI behavior",
    };
  }

  if (state.effective.source === "env") {
    const keyPhrase =
      state.effective.keySource === "keychain"
        ? "API key in OS keychain"
        : "API key";
    return {
      kind: "env",
      tone: "ready",
      summary: `AI: ${routeLabel} — configured from environment with ${keyPhrase}.`,
      actionLabel: "Settings › AI behavior",
    };
  }

  return {
    kind: "default_with_key",
    tone: "ready",
    summary: `AI: ${routeLabel} — API key saved in OS keychain.`,
    actionLabel: "Settings > AI",
  };
}

/**
 * Fired in this window when Settings saves the AI provider, a key, or clears
 * one, so every surface that reads the connection (the Assistant's setup
 * notice, Home, guided setup) re-reads it instead of keeping the state it
 * read at mount and contradicting Settings.
 */
export const AI_PROVIDER_STATE_CHANGED_EVENT =
  "nestor:ai-provider-state-changed";

export function announceAiProviderStateChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(AI_PROVIDER_STATE_CHANGED_EVENT));
}

/**
 * Reads the current AI provider control state from the desktop bridge without
 * running any network check or mutating settings. Returns null when the bridge
 * is unavailable (such as in isolated unit tests).
 *
 * The same state Settings shows: it is read again when Settings saves a
 * change, when the window regains focus, and whenever `refreshKey` changes
 * (a caller passes what it already watches, such as the Assistant's status).
 */
export function useAiConnectionState(
  refreshKey?: unknown,
): AiProviderControlState | null {
  const aiBridge =
    typeof window !== "undefined" ? window.nestor?.ai : undefined;
  const [state, setState] = useState<AiProviderControlState | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const reread = () => setRevision((current) => current + 1);
    window.addEventListener(AI_PROVIDER_STATE_CHANGED_EVENT, reread);
    window.addEventListener("focus", reread);
    return () => {
      window.removeEventListener(AI_PROVIDER_STATE_CHANGED_EVENT, reread);
      window.removeEventListener("focus", reread);
    };
  }, []);

  useEffect(() => {
    if (!aiBridge?.getState) return undefined;
    let active = true;
    void aiBridge
      .getState()
      .then((next) => {
        if (active) setState(next);
      })
      .catch(() => {
        // Keep the last good read: a failed re-read is not a missing key.
      });
    return () => {
      active = false;
    };
  }, [aiBridge, revision, refreshKey]);

  return state;
}

/**
 * Contextual AI connection line for pre-work onboarding surfaces (Guided setup
 * and first-run Home). Settings owns the connection. Reserve a tinted alert
 * for a specific operation the person actually tried (ADR 0042 / 0044).
 */
export function AiConnectionStatus(props: {
  className?: string;
  onOpenSettings: () => void;
  /** Optional override for tests or callers that already hold the state. */
  state?: AiProviderControlState | null;
  surface: "home" | "setup";
}) {
  const loaded = useAiConnectionState();
  const state = props.state !== undefined ? props.state : loaded;
  if (!state) return null;

  const presentation = describeAiConnectionState(state, props.surface);
  const isWarning = presentation.tone === "warning";

  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-(length:--text-small) leading-5",
        // A warning reads in body text beside its 6px dot, not amber (C2).
        isWarning ? "text-foreground" : "text-foreground-soft",
        props.className,
      )}
      data-ai-connection-status={presentation.kind}
      data-ai-connection-surface={props.surface}
      data-ai-connection-tone={presentation.tone}
      role={isWarning ? "status" : undefined}
    >
      <span className="inline-flex min-w-0 flex-1 items-center gap-2">
        <span
          aria-hidden="true"
          className={cn(
            "shrink-0 rounded-full",
            isWarning
              ? "size-1.5 bg-(--warning-text)"
              : "size-2 bg-(--info-text)",
          )}
        />
        <span className="min-w-0">{presentation.summary}</span>
      </span>
      <button
        className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-small) px-1.5 py-0.5 text-(length:--text-small) font-medium text-(--link) transition-colors hover:text-(--link-hover) focus-ring"
        data-ai-connection-settings
        onClick={props.onOpenSettings}
        type="button"
      >
        {presentation.actionLabel}
        <ArrowRight aria-hidden="true" className="size-3.5 shrink-0" />
      </button>
    </div>
  );
}
