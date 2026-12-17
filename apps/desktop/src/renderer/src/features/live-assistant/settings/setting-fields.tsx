import type { LiveAssistantSettingsPatch } from "@nestor/contracts";
import { useState, type ReactNode } from "react";
import { Input } from "@renderer/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";
import { Switch } from "@renderer/components/ui/switch";
import { Textarea } from "@renderer/components/ui/textarea";

import {
  SettingsRow,
  SETTINGS_MEASURE_CLASS,
} from "@renderer/components/settings-row";
import {
  Card,
  CardHeader,
  CardContent,
  CardDescription,
} from "@renderer/components/ui/card";

export function SettingRow(props: {
  label: string;
  hint?: string | undefined;
  children: ReactNode;
  toggle?: boolean;
}) {
  return (
    <SettingsRow
      className={
        props.toggle
          ? "grid-cols-[minmax(0,1fr)_auto] items-center md:grid-cols-[minmax(0,1fr)_auto]"
          : "md:grid-cols-[minmax(0,1fr)_16rem]"
      }
      label={props.label}
      description={props.hint}
      control={props.children}
    />
  );
}

export function ToggleSetting(props: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (value: boolean) => void | Promise<void>;
}) {
  return (
    <SettingRow toggle label={props.label} hint={props.hint}>
      <Switch
        aria-label={props.label}
        checked={props.checked}
        onCheckedChange={(value) => void props.onChange(value)}
      />
    </SettingRow>
  );
}

/** A text field that saves when it loses focus, not on every key. */
export function TextSetting(props: {
  label: string;
  hint?: string | undefined;
  value: string;
  multiline?: boolean;
  placeholder?: string;
  invalid?: boolean;
  onSave: (value: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<{ text: string }>();
  const save = async () => {
    if (!draft) return;
    if (draft.text !== props.value) await props.onSave(draft.text);
    // Reveal the stored value after validation, unless a new edit has begun.
    setDraft((current) => (current === draft ? undefined : current));
  };
  const shared = {
    "aria-label": props.label,
    "aria-invalid": props.invalid || undefined,
    value: draft?.text ?? props.value,
    placeholder: props.placeholder,
    onBlur: () => void save(),
  };
  return (
    <SettingRow label={props.label} hint={props.hint}>
      {props.multiline ? (
        <Textarea
          {...shared}
          onChange={(event) => setDraft({ text: event.target.value })}
        />
      ) : (
        <Input
          {...shared}
          onChange={(event) => setDraft({ text: event.target.value })}
          onKeyDown={(event) =>
            event.key === "Enter" && event.currentTarget.blur()
          }
        />
      )}
    </SettingRow>
  );
}

export function ChoiceSetting<T extends string>(props: {
  label: string;
  hint?: string;
  value: T;
  onOpen?: () => void;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <SettingRow label={props.label} hint={props.hint}>
      <Select
        value={props.value}
        onOpenChange={(open) => {
          if (open) props.onOpen?.();
        }}
        onValueChange={(value) => props.onChange(value as T)}
      >
        <SelectTrigger aria-label={props.label} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          {props.options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

export type SaveSettings = (patch: LiveAssistantSettingsPatch) => Promise<void>;

/** A titled group of settings. */
export function SettingsSection(props: {
  title: string;
  detail?: string | null;
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0 bg-(--surface-panel)">
      <CardHeader className="gap-1 border-b border-(--surface-panel-border)">
        <h2 className="text-(length:--text-title) font-semibold text-(--text-headline)">
          {props.title}
        </h2>
        {props.detail ? (
          <CardDescription>{props.detail}</CardDescription>
        ) : null}
      </CardHeader>
      <CardContent>
        <div className={SETTINGS_MEASURE_CLASS}>{props.children}</div>
      </CardContent>
    </Card>
  );
}
