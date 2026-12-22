import { useId, type ReactNode } from "react";
import type {
  BrowserCompanionBridge,
  CompanionPairedBrowser,
  CompanionPairingSession,
  DetectedExternalBrowserProfile,
  ExternalBrowserMode,
} from "@nestor/contracts";
import { Check } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";
import { cn } from "@renderer/lib/cn";
import { CompanionUpdateCallout } from "./settings-external-browser-update-callout";
import { SETTINGS_MEASURE_CLASS, SettingsRow } from "./settings-row";

export type Tone = "positive" | "warning" | "neutral" | "danger";
export type Feedback = { tone: Tone; text: string } | null;

const TONE_CLASS: Record<Tone, string> = {
  positive:
    "border-(--success-border) bg-(--success-surface) text-(--success-text)",
  warning:
    "border-(--surface-panel-border) bg-(--surface-panel) text-foreground",
  neutral: "border-(--surface-panel-border) bg-secondary text-foreground-soft",
  danger: "border-destructive/40 bg-(--danger-surface) text-destructive",
};
const FEEDBACK_TEXT_CLASS: Record<Tone, string> = {
  positive: "text-(--success-text)",
  warning: "text-(--warning-text)",
  neutral: "text-foreground-soft",
  danger: "text-destructive",
};

/** The companion bridge, or nothing on builds and tests that lack it. */
export function companionBridge(): BrowserCompanionBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Partial<Window>).nestor?.browser?.companion;
}

export function profileOptionLabel(
  profile: DetectedExternalBrowserProfile,
): string {
  const base = `${profile.browserLabel} — ${profile.profileLabel}`;
  return profile.isDefaultSystemBrowser ? `${base} (Daily browser)` : base;
}

interface ModeOption {
  id: ExternalBrowserMode;
  label: string;
  detail: string;
  note?: string;
}

function modeOptions(connected: boolean): ModeOption[] {
  return [
    {
      id: "built_in_only",
      label: "Built-in browser only",
      detail: "Use Nestor’s built-in browser for searches and applications.",
    },
    {
      id: "auto_switch_on_issue",
      label: "Built-in first, switch on issues",
      detail:
        "Try Nestor’s browser first. If a site blocks a search or application, continue in your selected profile.",
      note: connected ? "Recommended" : "Recommended once connected",
    },
    {
      id: "always_external",
      label: "Always use my browser",
      detail:
        "Use your selected browser profile for searches and applications.",
    },
  ];
}

export function Pill(props: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-(length:--text-small) font-medium",
        TONE_CLASS[props.tone],
      )}
      data-external-browser-status={props.tone}
    >
      <span
        aria-hidden="true"
        className={cn(
          "rounded-full",
          props.tone === "warning"
            ? "size-1.5 bg-(--warning-text)"
            : "size-2 bg-current",
        )}
      />
      {props.children}
    </span>
  );
}

export function FeedbackLine(props: { feedback: Feedback; testId?: string }) {
  if (!props.feedback) return null;
  return (
    <p
      className={cn(
        "text-(length:--text-small) leading-5",
        FEEDBACK_TEXT_CLASS[props.feedback.tone],
      )}
      data-testid={props.testId}
      role={props.feedback.tone === "danger" ? "alert" : "status"}
    >
      {props.feedback.text}
    </p>
  );
}

function expiryText(expiresAt: string): string | null {
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** The code to type in the browser, and the steps around it. */
export function PairingCard(props: {
  pairing: CompanionPairingSession;
  copied: boolean;
  disabled: boolean;
  onCopy: () => void;
  onOpenExtensions: () => void;
  onRevealFolder: () => void;
  onCancel: () => void;
}) {
  const expires = expiryText(props.pairing.expiresAt);
  return (
    <div
      className={cn(
        "grid min-w-0 gap-3 rounded-(--radius-field) border border-(--surface-panel-border) bg-background/30 p-3",
        SETTINGS_MEASURE_CLASS,
      )}
      data-testid="external-browser-pairing"
    >
      <ol className="grid list-decimal gap-1 pl-5 text-(length:--text-small) leading-5 text-foreground-soft">
        <li>
          Open your browser's extensions page, turn on Developer mode and leave
          it on.
        </li>
        <li>
          Drag the highlighted extension folder onto that page. Nestor connects
          by itself.
        </li>
        <li>
          Still not connected? Click the Nestor icon in your browser's toolbar
          and type this code.
        </li>
      </ol>
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <output
          aria-label="Connection code"
          className="select-all rounded-(--radius-small) border border-(--surface-panel-border) bg-(--input) px-3 py-1.5 text-(length:--text-heading-1) font-semibold tabular-nums text-(--text-headline)"
        >
          {props.pairing.code}
        </output>
        <Button onClick={props.onCopy} size="compact" variant="secondary">
          {props.copied ? "Copied" : "Copy code"}
        </Button>
        {expires ? (
          <span className="text-(length:--text-small) text-foreground-soft">
            Works until {expires}
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Button
          disabled={props.disabled}
          onClick={props.onOpenExtensions}
          size="compact"
          variant="outline"
        >
          Open extensions page
        </Button>
        <Button
          disabled={props.disabled}
          onClick={props.onRevealFolder}
          size="compact"
          variant="outline"
        >
          Open extension folder
        </Button>
        <Button
          disabled={props.disabled}
          onClick={props.onCancel}
          size="compact"
          variant="ghost"
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** One connected browser with its pin, test and disconnect actions. */
export function PairedBrowserRow(props: {
  browser: CompanionPairedBrowser;
  isPinned: boolean;
  disabled: boolean;
  testing: boolean;
  testFeedback: Feedback;
  copiedExtensionsUrl: boolean;
  onPin: () => void;
  onTest: () => void;
  onUnpair: () => void;
  onOpenExtensions: () => void;
  onCopyExtensionsUrl: () => void;
  onRevealFolder: () => void;
}) {
  const { browser } = props;
  const needsUpdate = Boolean(
    browser.updateRequired || !browser.protocolCompatible,
  );
  return (
    <li className="grid min-w-0 gap-1.5 rounded-(--radius-small) border border-(--surface-panel-border) px-3 py-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 truncate text-(length:--text-body) font-medium text-foreground">
          {browser.name}
        </span>
        <span aria-hidden="true" className="text-foreground-muted">
          ·
        </span>
        <span
          className={cn(
            "inline-flex items-center gap-1.5 text-(length:--text-small)",
            browser.connected
              ? "text-(--success-text)"
              : "text-foreground-soft",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "size-1.5 rounded-full",
              browser.connected ? "bg-(--success-text)" : "bg-foreground-muted",
            )}
          />
          {browser.connected ? "Open" : "Closed"}
        </span>
        {props.isPinned ? (
          browser.connected ? (
            <Pill tone="positive">In use</Pill>
          ) : (
            <Pill tone="neutral">Selected</Pill>
          )
        ) : null}
        <span className="ml-auto flex flex-wrap gap-1.5">
          {props.isPinned ? null : (
            <Button
              aria-label={`Use this browser: ${browser.name}`}
              disabled={props.disabled}
              onClick={props.onPin}
              size="xs"
              variant="outline"
            >
              Use this browser
            </Button>
          )}
          <Button
            aria-label={`Test ${browser.name}`}
            disabled={props.testing}
            onClick={props.onTest}
            size="xs"
            variant="outline"
          >
            Test
          </Button>
          <Button
            aria-label={`Disconnect ${browser.name}`}
            disabled={props.disabled}
            onClick={props.onUnpair}
            size="xs"
            variant="ghost"
          >
            Disconnect
          </Button>
        </span>
      </div>
      {needsUpdate ? (
        <CompanionUpdateCallout
          browserId={browser.id}
          copiedExtensionsUrl={props.copiedExtensionsUrl}
          disabled={props.disabled}
          onCopyExtensionsUrl={props.onCopyExtensionsUrl}
          onOpenExtensions={props.onOpenExtensions}
          onRevealFolder={props.onRevealFolder}
        />
      ) : null}
      <FeedbackLine
        feedback={props.testFeedback}
        testId={`external-browser-test-${browser.id}`}
      />
    </li>
  );
}

/** Which installed browser and profile Nestor opens applications in. */
export function ProfilePickerRow(props: {
  profiles: readonly DetectedExternalBrowserProfile[];
  selected: DetectedExternalBrowserProfile | undefined;
  loading: boolean;
  onChoose: (key: string) => void;
}) {
  const labelId = useId();
  return (
    <SettingsRow
      label="Your browser"
      labelId={labelId}
      description="The browser and profile Nestor should use when an application runs outside the built-in browser."
      footer={
        props.selected?.isDefaultSystemBrowser ? (
          // A note, not a callout: body text beside a small info dot, as the
          // AI status line does, never a full-width tinted box (C2).
          <p
            className="flex items-start gap-2 text-(length:--text-small) leading-5 text-foreground-soft"
            data-testid="external-browser-daily-hint"
          >
            <span
              aria-hidden="true"
              className="mt-2 size-1.5 shrink-0 rounded-full bg-(--info-text)"
            />
            <span>
              This is your daily default browser — Nestor tabs will open in the
              background, or pick a separate Chrome profile instead.
            </span>
          </p>
        ) : null
      }
      control={
        props.profiles.length === 0 ? (
          <p className="max-w-64 text-(length:--text-small) leading-5 text-foreground-soft">
            {props.loading
              ? "Looking for browsers…"
              : "No supported browsers found on this computer."}
          </p>
        ) : (
          <Select
            onValueChange={props.onChoose}
            {...(props.selected ? { value: props.selected.key } : {})}
          >
            <SelectTrigger
              aria-labelledby={labelId}
              className="w-80"
              {...(props.selected
                ? { title: profileOptionLabel(props.selected) }
                : {})}
            >
              <SelectValue placeholder="Choose a browser…" />
            </SelectTrigger>
            <SelectContent>
              {props.profiles.map((profile) => (
                <SelectItem key={profile.key} value={profile.key}>
                  <span className="min-w-0 truncate">
                    {profileOptionLabel(profile)}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      }
    />
  );
}

/**
 * The three places an application can run, as pressable cards. Pressed
 * buttons rather than radios: App & device keeps one picker semantics, the
 * same as Appearance and Speed.
 */
export function ModePicker(props: {
  value: ExternalBrowserMode;
  connected: boolean;
  onChange: (mode: ExternalBrowserMode) => void;
}) {
  return (
    <div className={cn("grid gap-2", SETTINGS_MEASURE_CLASS)}>
      <div
        aria-label="Where searches and applications run"
        className="grid gap-2 sm:auto-rows-fr sm:grid-cols-3"
        role="group"
      >
        {modeOptions(props.connected).map((option) => {
          const selected = option.id === props.value;
          return (
            <button
              aria-pressed={selected}
              className={cn(
                "flex h-full min-h-11 cursor-pointer flex-col justify-start gap-0.5 rounded-(--radius-small) border px-3 py-2 text-left text-(length:--text-small) font-semibold transition-colors focus-visible:outline-none focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                selected
                  ? "border-primary bg-primary/10 text-(--text-headline) ring-1 ring-primary"
                  : "border-(--control-border) bg-background/30 text-foreground-soft hover:border-(--control-border-hover)",
              )}
              data-external-browser-mode={option.id}
              key={option.id}
              onClick={() => props.onChange(option.id)}
              type="button"
            >
              <span className="flex items-center gap-2">
                {selected ? (
                  <Check
                    aria-hidden="true"
                    className="size-4 shrink-0 text-primary"
                  />
                ) : null}
                {option.label}
              </span>
              {option.note ? (
                <span className="text-xs font-medium text-primary">
                  {option.note}
                </span>
              ) : null}
              <span className="font-normal leading-5 text-foreground-soft">
                {option.detail}
              </span>
            </button>
          );
        })}
      </div>
      <p
        className="rounded-(--radius-small) border border-(--surface-panel-border) bg-secondary/40 px-2.5 py-1.5 text-(length:--text-small) leading-5 text-foreground-soft"
        data-testid="external-browser-tradeoff-note"
      >
        Using your own browser keeps your existing sign-ins and avoids retries
        on sites that block built-in browsers, which saves time and AI usage.
        Nestor opens those tabs in the background inside the browser profile you
        pick below.
      </p>
    </div>
  );
}
