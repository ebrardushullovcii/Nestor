import {
  getAiProviderPreset,
  inferAiProviderPresetFromBaseUrl,
  type AiProviderControlState,
} from "@nestor/contracts";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@renderer/lib/cn";

export type AiConnectionStatusKind =
  | "bundled_free"
  | "default_with_key"
  | "in_app"
  | "env"
  | "missing_credentials";

export type AiConnectionStatusTone = "ready" | "warning";

export interface AiConnectionPresentation {
  readonly kind: AiConnectionStatusKind;
  readonly tone: AiConnectionStatusTone;
  readonly summary: string;
  readonly actionLabel: string;
}

/**
 * Summarizes the active AI configuration in plain language without probing the
 * network or reading secrets. Distinguishes the free bundled provider that
 * needs no API key, configured personal/app routes, and missing credentials.
 */
export function describeAiConnectionState(
  state: AiProviderControlState,
): AiConnectionPresentation {
  const { effective } = state;
  const providerLabel = getAiProviderPreset(effective.providerId).label;
  const model = effective.model.trim();
  const routeLabel = model ? `${providerLabel} (${model})` : providerLabel;
  const isFreeBundledRoute =
    effective.providerId === "opencode_go" &&
    model.toLowerCase().endsWith("-free") &&
    (!effective.baseUrl ||
      inferAiProviderPresetFromBaseUrl(effective.baseUrl) === "opencode_go");

  if (!effective.hasApiKey) {
    if (isFreeBundledRoute) {
      if (effective.source === "in_app") {
        return {
          kind: "bundled_free",
          tone: "ready",
          summary: `AI: ${routeLabel} — configured in Settings (free route, no API key needed).`,
          actionLabel: "Settings > AI",
        };
      }
      if (effective.source === "env") {
        return {
          kind: "bundled_free",
          tone: "ready",
          summary: `AI: ${routeLabel} — configured via .env.local (free route, no API key needed).`,
          actionLabel: "Settings > AI",
        };
      }
      return {
        kind: "bundled_free",
        tone: "ready",
        summary: `AI: ${routeLabel} — free bundled provider, no API key needed.`,
        actionLabel: "Settings > AI",
      };
    }

    const sourceNote =
      effective.source === "in_app"
        ? "configured in Settings"
        : effective.source === "env"
          ? "configured via .env.local"
          : "selected";

    if (!model && effective.providerId === "custom") {
      return {
        kind: "missing_credentials",
        tone: "warning",
        summary: `AI needs setup: ${providerLabel} is ${sourceNote} without a model or API key. Finish setup or switch providers in Settings > AI.`,
        actionLabel: "Settings > AI",
      };
    }

    return {
      kind: "missing_credentials",
      tone: "warning",
      summary: `AI needs an API key: ${routeLabel} is ${sourceNote} without an API key. Add a key or switch providers in Settings > AI.`,
      actionLabel: "Settings > AI",
    };
  }

  if (effective.source === "in_app") {
    const keyPhrase =
      effective.keySource === "keychain"
        ? "API key in OS keychain"
        : "API key from .env.local";
    return {
      kind: "in_app",
      tone: "ready",
      summary: `AI: ${routeLabel} — configured in Settings with ${keyPhrase}.`,
      actionLabel: "Settings > AI",
    };
  }

  if (effective.source === "env") {
    const keyPhrase =
      effective.keySource === "keychain"
        ? "API key in OS keychain"
        : "API key";
    return {
      kind: "env",
      tone: "ready",
      summary: `AI: ${routeLabel} — configured via .env.local with ${keyPhrase}.`,
      actionLabel: "Settings > AI",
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
 * Reads the current AI provider control state from the desktop bridge without
 * running any network check or mutating settings. Returns null when the bridge
 * is unavailable (such as in isolated unit tests).
 */
export function useAiConnectionState(): AiProviderControlState | null {
  const aiBridge =
    typeof window !== "undefined" ? window.nestor?.ai : undefined;
  const [state, setState] = useState<AiProviderControlState | null>(null);

  useEffect(() => {
    if (!aiBridge?.getState) return undefined;
    let active = true;
    void aiBridge
      .getState()
      .then((next) => {
        if (active) setState(next);
      })
      .catch(() => {
        if (active) setState(null);
      });
    return () => {
      active = false;
    };
  }, [aiBridge]);

  return state;
}

/**
 * Contextual AI connection line for pre-work onboarding surfaces (Guided setup
 * and first-run Home). Plain line when ready (ADR 0042 / 0044); amber notice
 * when the configured provider is missing credentials, never gating work.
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

  const presentation = describeAiConnectionState(state);
  const isWarning = presentation.tone === "warning";

  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-(length:--text-small) leading-5",
        isWarning
          ? "rounded-(--radius-field) border border-(--warning-border) bg-(--warning-surface) px-3.5 py-2.5 text-(--warning-text)"
          : "text-foreground-soft",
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
            "size-2 shrink-0 rounded-full",
            isWarning ? "bg-(--warning-text)" : "bg-(--info-text)",
          )}
        />
        <span className="min-w-0">{presentation.summary}</span>
      </span>
      <button
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-(--radius-small) px-1.5 py-0.5 text-(length:--text-small) font-medium transition-colors focus-ring",
          isWarning
            ? "border border-(--warning-border) bg-(--surface-panel) text-foreground hover:bg-secondary/60"
            : "text-(--link) hover:text-(--link-hover)",
        )}
        data-ai-connection-settings
        onClick={props.onOpenSettings}
        type="button"
      >
        {presentation.actionLabel}
        <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
      </button>
    </div>
  );
}
