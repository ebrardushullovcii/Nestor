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
import { Badge } from "@renderer/components/ui/badge";
import { Link2, Sparkles } from "lucide-react";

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

/** What a setting costs or needs, shown beside its name. */
interface SettingTag {
  kind: "ai" | "needs";
  label: string;
}
/** Sends extra requests to your AI provider, which may charge for them. */
export const AI_REQUESTS: SettingTag = { kind: "ai", label: "AI requests" };
export const needs = (what: string): SettingTag => ({
  kind: "needs",
  label: "Needs " + what,
});
const tagLook = {
  ai: { Icon: Sparkles, variant: "default" },
  needs: { Icon: Link2, variant: "secondary" },
} as const;

function Tags({ tags }: { tags?: readonly SettingTag[] | undefined }) {
  return tags?.map(({ kind, label }) => {
    const { Icon, variant } = tagLook[kind];
    return (
      <Badge
        key={label}
        variant={variant}
        className="ml-1.5 align-middle font-normal"
      >
        <Icon aria-hidden />
        {label}
      </Badge>
    );
  });
}

interface RowText {
  label: string;
  hint?: ReactNode;
  tags?: readonly SettingTag[] | undefined;
  /** Something to press that belongs to this setting. */
  footer?: ReactNode;
}

export function SettingRow(
  props: RowText & { children: ReactNode; layout?: "switch" | "below" },
) {
  return (
    <SettingsRow
      layout={props.layout ?? "field"}
      // Beside a tall field the hint stays under its name.
      className="[&>div>div:first-child]:content-start"
      label={
        <>
          {props.label}
          <Tags tags={props.tags} />
        </>
      }
      description={props.hint}
      footer={props.footer}
      control={props.children}
    />
  );
}

export function ToggleSetting(
  props: RowText & {
    checked: boolean;
    onChange: (value: boolean) => void | Promise<void>;
  },
) {
  return (
    <SettingRow layout="switch" {...props}>
      <Switch
        aria-label={props.label}
        checked={props.checked}
        onCheckedChange={(value) => void props.onChange(value)}
      />
    </SettingRow>
  );
}

/** A text field that saves when it loses focus, not on every key. */
export function TextSetting(
  props: RowText & {
    value: string;
    multiline?: boolean;
    placeholder?: string;
    invalid?: boolean;
    onSave: (value: string) => Promise<void>;
  },
) {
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
    <SettingRow {...props}>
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

export function ChoiceSetting<T extends string>(
  props: RowText & {
    /** Null when nothing is chosen: `placeholder` stands there. */
    value: T | null;
    placeholder?: string;
    onOpen?: () => void;
    options: ReadonlyArray<{ value: T; label: string }>;
    onChange: (value: T) => void;
  },
) {
  return (
    <SettingRow {...props}>
      <Select
        value={props.value ?? ""}
        disabled={!props.options.length}
        onOpenChange={(open) => {
          if (open) props.onOpen?.();
        }}
        onValueChange={(value) => props.onChange(value as T)}
      >
        <SelectTrigger aria-label={props.label} className="w-full">
          <SelectValue placeholder={props.placeholder} />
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
  /** Its content takes the card's whole height, as a chat does. */
  fill?: boolean;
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
      <CardContent
        className={props.fill ? "flex min-h-0 flex-1 flex-col" : undefined}
      >
        {props.fill ? (
          props.children
        ) : (
          <div className={SETTINGS_MEASURE_CLASS}>{props.children}</div>
        )}
      </CardContent>
    </Card>
  );
}
