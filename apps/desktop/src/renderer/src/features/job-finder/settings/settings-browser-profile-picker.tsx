import { useId } from "react";
import type { DetectedExternalBrowserProfile } from "@nestor/contracts";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";

import { SettingsRow } from "@renderer/components/settings-row";

import { profileOptionLabel } from "./settings-external-browser-parts";
export function ProfilePickerRow(props: {
  profiles: readonly DetectedExternalBrowserProfile[];
  selected: DetectedExternalBrowserProfile | undefined;
  loading: boolean;
  failed: boolean;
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
              : props.failed
                ? "Browser list unavailable."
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
